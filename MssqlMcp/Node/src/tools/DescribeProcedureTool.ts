import sql from "mssql";
import { Tool } from "@modelcontextprotocol/sdk/types.js";

export class DescribeProcedureTool implements Tool {
  [key: string]: any;
  name = "describe_procedure";
  description =
    "Returns the full definition and parameter list of a stored procedure in the MSSQL database.";
  inputSchema = {
    type: "object",
    properties: {
      procedureName: {
        type: "string",
        description:
          "Name of the stored procedure, optionally schema-qualified. Example: \"dbo.usp_GetOrders\" or just \"usp_GetOrders\"",
      },
      connection: {
        type: "string",
        description: "Name of the SQL connection to use, as defined in connections.json. Defaults to the configured default connection."
      },
    },
    required: ["procedureName"],
  } as any;

  async run(params: { procedureName: string }, pool: sql.ConnectionPool) {
    try {
      const { procedureName } = params;

      // Split optional schema prefix
      const parts = procedureName.split(".");
      const [schemaName, spName] =
        parts.length === 2 ? parts : ["dbo", parts[0]];

      const request = pool.request();
      request.input("schemaName", sql.NVarChar, schemaName);
      request.input("spName", sql.NVarChar, spName);

      // Fetch definition
      const defResult = await request.query(`
        SELECT
          m.definition,
          o.create_date  AS created,
          o.modify_date  AS lastModified
        FROM sys.sql_modules m
        JOIN sys.objects     o ON o.object_id = m.object_id
        JOIN sys.schemas     s ON s.schema_id = o.schema_id
        WHERE o.type = 'P'
          AND s.name  = @schemaName
          AND o.name  = @spName
      `);

      if (defResult.recordset.length === 0) {
        return {
          success: false,
          message: `Stored procedure '${procedureName}' not found.`,
        };
      }

      // Fetch parameters
      const paramRequest = pool.request();
      paramRequest.input("schemaName", sql.NVarChar, schemaName);
      paramRequest.input("spName", sql.NVarChar, spName);

      const paramResult = await paramRequest.query(`
        SELECT
          p.name                          AS parameterName,
          t.name                          AS dataType,
          p.max_length                    AS maxLength,
          p.precision,
          p.scale,
          p.is_output                     AS isOutput,
          p.has_default_value             AS hasDefaultValue,
          p.default_value                 AS defaultValue
        FROM sys.parameters      p
        JOIN sys.types            t ON t.user_type_id = p.user_type_id
        JOIN sys.objects          o ON o.object_id    = p.object_id
        JOIN sys.schemas          s ON s.schema_id    = o.schema_id
        WHERE s.name = @schemaName
          AND o.name = @spName
        ORDER BY p.parameter_id
      `);

      const { definition, created, lastModified } = defResult.recordset[0];

      return {
        success: true,
        procedure: {
          schema: schemaName,
          name: spName,
          created,
          lastModified,
          definition,
          parameters: paramResult.recordset,
        },
      };
    } catch (error) {
      console.error("Error describing procedure:", error);
      return {
        success: false,
        message: `Failed to describe procedure: ${error}`,
      };
    }
  }
}
