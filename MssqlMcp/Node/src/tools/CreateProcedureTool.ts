import sql from "mssql";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { getReadonly } from "../connectionManager.js";

export class CreateProcedureTool implements Tool {
  [key: string]: any;
  name = "create_procedure";
  description =
    "Creates or alters a stored procedure in the MSSQL database. " +
    "The body must be a complete CREATE OR ALTER PROCEDURE statement. " +
    "Only use this for DDL operations on stored procedures.";
  inputSchema = {
    type: "object",
    properties: {
      definition: {
        type: "string",
        description:
          "Full T-SQL definition starting with CREATE OR ALTER PROCEDURE (or CREATE PROCEDURE / ALTER PROCEDURE).",
      },
      connection: {
        type: "string",
        description: "Name of the SQL connection to use, as defined in connections.json. Defaults to the configured default connection."
      },
    },
    required: ["definition"],
  } as any;

  private static readonly ALLOWED_STARTS = [
    /^\s*CREATE\s+OR\s+ALTER\s+PROCEDURE\b/i,
    /^\s*CREATE\s+PROCEDURE\b/i,
    /^\s*ALTER\s+PROCEDURE\b/i,
    /^\s*CREATE\s+OR\s+ALTER\s+PROC\b/i,
    /^\s*CREATE\s+PROC\b/i,
    /^\s*ALTER\s+PROC\b/i,
  ];

  private validate(definition: string): { isValid: boolean; error?: string } {
    if (!definition || typeof definition !== "string" || !definition.trim()) {
      return { isValid: false, error: "Definition must be a non-empty string." };
    }

    const startsWithProcStatement = CreateProcedureTool.ALLOWED_STARTS.some(
      (re) => re.test(definition)
    );
    if (!startsWithProcStatement) {
      return {
        isValid: false,
        error:
          "Definition must start with CREATE [OR ALTER] PROCEDURE or ALTER PROCEDURE.",
      };
    }

    if (definition.length > 500_000) {
      return {
        isValid: false,
        error: "Definition exceeds maximum allowed length of 500,000 characters.",
      };
    }

    return { isValid: true };
  }

  async run(params: { definition: string; connection?: string }, pool: sql.ConnectionPool) {
    try {
      const { definition, connection } = params;

      if (getReadonly(connection)) {
        return {
          success: false,
          message: `Connection '${connection || "default"}' is readonly. Create/alter procedure operations are not allowed.`,
          error: "READONLY_CONNECTION",
        };
      }

      const validation = this.validate(definition);
      if (!validation.isValid) {
        return {
          success: false,
          message: `Validation failed: ${validation.error}`,
          error: "VALIDATION_FAILED",
        };
      }

      const request = pool.request();
      await request.batch(definition);

      return {
        success: true,
        message: "Stored procedure created/altered successfully.",
      };
    } catch (error) {
      console.error("Error creating procedure:", error);
      const msg = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        message: `Failed to create/alter procedure: ${msg}`,
        error: "EXECUTION_FAILED",
      };
    }
  }
}
