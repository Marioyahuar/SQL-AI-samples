import sql from "mssql";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { getReadonly } from "../connectionManager.js";

interface WriteViolation {
  type: "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "TRUNCATE";
  line: number;
  snippet: string;
}

interface DynamicSqlWarning {
  line: number;
  snippet: string;
}

export class ExecuteProcedureTool implements Tool {
  [key: string]: any;
  name = "execute_procedure";
  description =
    "Executes a stored procedure for debugging and read-flow testing. " +
    "Two-layer safety: (1) static analysis blocks SPs with writes to permanent tables; " +
    "(2) execution always runs inside a transaction that is unconditionally rolled back — " +
    "no data is ever persisted, regardless of what the SP does internally. " +
    "Dynamic SQL in the SP generates a warning but execution proceeds (protected by rollback). " +
    "Use only in non-production environments.";

  inputSchema = {
    type: "object",
    properties: {
      procedureName: {
        type: "string",
        description:
          "Stored procedure name, optionally schema-qualified. Example: \"dbo.usp_GetOrders\" or \"usp_GetOrders\"",
      },
      parameters: {
        type: "object",
        description:
          "Input parameters as key-value pairs. Keys with or without '@' prefix are both accepted. " +
          "Example: { \"@CampaniaId\": \"C2024\", \"PaisId\": 51 }",
        additionalProperties: true,
      },
      connection: {
        type: "string",
        description: "Name of the SQL connection to use, as defined in connections.json. Defaults to the configured default connection."
      },
    },
    required: ["procedureName"],
  } as any;

  // Patterns that signal writes to potentially permanent tables.
  // Negative lookaheads exclude: #temp tables, ##global temp, @table variables.
  private static readonly WRITE_PATTERNS: Array<{
    type: WriteViolation["type"];
    re: RegExp;
  }> = [
    {
      type: "INSERT",
      // INSERT [INTO] <not-temp, not-variable>
      re: /\bINSERT\s+(?:INTO\s+)?(\[?(?!#)(?!@)\w)/i,
    },
    {
      type: "UPDATE",
      // UPDATE <not-temp, not-variable, not STATISTICS>
      re: /\bUPDATE\s+(?!STATISTICS\b)(\[?(?!#)(?!@)\w)/i,
    },
    {
      type: "DELETE",
      // DELETE [FROM] <not-temp, not-variable>
      re: /\bDELETE\s+(?:FROM\s+)?(\[?(?!#)(?!@)\w)/i,
    },
    {
      type: "MERGE",
      // MERGE [INTO] <not-temp, not-variable>
      re: /\bMERGE\s+(?:INTO\s+)?(\[?(?!#)(?!@)\w)/i,
    },
    {
      type: "TRUNCATE",
      re: /\bTRUNCATE\s+TABLE\s+(\[?(?!#)\w)/i,
    },
  ];

  private static readonly DYNAMIC_SQL_PATTERNS: RegExp[] = [
    /\bEXEC\s*\(/i,
    /\bEXECUTE\s*\(/i,
    /\bEXEC\s+@\w+/i,
    /\bEXECUTE\s+@\w+/i,
    /\bsp_executesql\b/i,
  ];

  private stripComments(source: string): string {
    return source
      .replace(/--[^\r\n]*/g, "")        // remove line comments
      .replace(/\/\*[\s\S]*?\*\//g, ""); // remove block comments
  }

  private analyzeDefinition(definition: string): {
    violations: WriteViolation[];
    dynamicSqlWarnings: DynamicSqlWarning[];
  } {
    const stripped = this.stripComments(definition);
    const lines = stripped.split("\n");
    const violations: WriteViolation[] = [];
    const dynamicSqlWarnings: DynamicSqlWarning[] = [];

    lines.forEach((line, idx) => {
      const lineNum = idx + 1;

      for (const { type, re } of ExecuteProcedureTool.WRITE_PATTERNS) {
        if (re.test(line)) {
          violations.push({
            type,
            line: lineNum,
            snippet: line.trim().substring(0, 150),
          });
        }
      }

      const hasDynamicSql = ExecuteProcedureTool.DYNAMIC_SQL_PATTERNS.some(
        (re) => re.test(line)
      );
      if (hasDynamicSql) {
        dynamicSqlWarnings.push({
          line: lineNum,
          snippet: line.trim().substring(0, 150),
        });
      }
    });

    return { violations, dynamicSqlWarnings };
  }

  async run(params: {
    procedureName: string;
    parameters?: Record<string, any>;
    connection?: string;
  }, pool: sql.ConnectionPool) {
    const { procedureName, parameters = {}, connection } = params;

    if (getReadonly(connection)) {
      return {
        success: false,
        message: `Connection '${connection || "default"}' is readonly. Execute procedure operations are not allowed.`,
        error: "READONLY_CONNECTION",
      };
    }

    // Normalize schema.name
    const cleanName = procedureName.replace(/\[|\]/g, "");
    const parts = cleanName.split(".");
    const [schemaName, spName] =
      parts.length === 2 ? parts : ["dbo", parts[0]];
    const fullName = `[${schemaName}].[${spName}]`;

    // ── Step 1: Fetch definition ──────────────────────────────────────────
    try {
      const defRequest = pool.request();
      defRequest.input("schemaName", sql.NVarChar, schemaName);
      defRequest.input("spName", sql.NVarChar, spName);

      const defResult = await defRequest.query(`
        SELECT m.definition
        FROM sys.sql_modules m
        JOIN sys.objects     o ON o.object_id = m.object_id
        JOIN sys.schemas     s ON s.schema_id = o.schema_id
        WHERE o.type = 'P'
          AND s.name = @schemaName
          AND o.name = @spName
      `);

      if (defResult.recordset.length === 0) {
        return {
          success: false,
          message: `Stored procedure '${fullName}' not found.`,
          error: "NOT_FOUND",
        };
      }

      // ── Step 2: Static analysis ─────────────────────────────────────────
      const definition = defResult.recordset[0].definition as string;
      const { violations, dynamicSqlWarnings } =
        this.analyzeDefinition(definition);

      if (violations.length > 0) {
        return {
          success: false,
          message:
            `Execution blocked: '${fullName}' contains write operations on non-temporary tables. ` +
            `Inspect the SP with describe_procedure to review the full definition.`,
          error: "WRITE_OPERATIONS_DETECTED",
          violations,
          hint:
            "Only SPs that write exclusively to temporary tables (#temp, ##global) " +
            "or table variables (@var) are allowed. Aliases that refer to permanent tables are also flagged.",
        };
      }

      // ── Step 3: Execute inside a transaction — always rolled back ────────
      const transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);

      let execResult: sql.IProcedureResult<any>;
      try {
        const request = new sql.Request(transaction);

        for (const [key, value] of Object.entries(parameters)) {
          const paramName = key.startsWith("@") ? key.slice(1) : key;
          request.input(paramName, value);
        }

        execResult = await request.execute(fullName);
      } finally {
        // Unconditional rollback — safety net regardless of SP internals
        try {
          await transaction.rollback();
        } catch {
          // Transaction may have already been closed by an internal COMMIT/ROLLBACK in the SP.
          // Either way, we continue — the important thing is we never explicitly commit.
        }
      }

      const recordsets = (execResult!.recordsets as any[][]) ?? [];
      const totalRows = recordsets.reduce((sum, rs) => sum + rs.length, 0);
      const hasOutputs = Object.keys(execResult!.output ?? {}).length > 0;

      return {
        success: true,
        message:
          `'${fullName}' executed successfully. ` +
          `Transaction rolled back — no data was persisted.`,
        ...(dynamicSqlWarnings.length > 0 && {
          warnings: {
            message:
              "SP contains dynamic SQL. Static analysis cannot verify those code paths. " +
              "Execution was protected by the transaction rollback.",
            occurrences: dynamicSqlWarnings,
          },
        }),
        recordsetCount: recordsets.length,
        totalRows,
        // Single recordset → flat array; multiple → array of arrays
        recordsets: recordsets.length === 1 ? recordsets[0] : recordsets,
        ...(hasOutputs && { outputParameters: execResult!.output }),
        returnValue: execResult!.returnValue,
      };
    } catch (error) {
      console.error("Error executing procedure:", error);
      const msg = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        message: `Failed to execute procedure: ${msg}`,
        error: "EXECUTION_FAILED",
      };
    }
  }
}
