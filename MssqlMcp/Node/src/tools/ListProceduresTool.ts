import sql from "mssql";
import { Tool } from "@modelcontextprotocol/sdk/types.js";

export class ListProceduresTool implements Tool {
  [key: string]: any;
  name = "list_procedures";
  description = "Lists stored procedures in the MSSQL database, optionally filtered by schema.";
  inputSchema = {
    type: "object",
    properties: {
      schemas: {
        type: "array",
        description: "Schemas to filter by (optional). Example: [\"dbo\"]",
        items: { type: "string" },
        minItems: 0,
      },
      connection: {
        type: "string",
        description: "Name of the SQL connection to use, as defined in connections.json. Defaults to the configured default connection."
      },
    },
    required: [],
  } as any;

  async run(params: any, pool: sql.ConnectionPool) {
    try {
      const { schemas } = params || {};
      const request = pool.request();
      const schemaFilter =
        schemas && schemas.length > 0
          ? `AND ROUTINE_SCHEMA IN (${schemas.map((s: string) => `'${s}'`).join(", ")})`
          : "";
      const query = `
        SELECT
          ROUTINE_SCHEMA AS [schema],
          ROUTINE_NAME   AS [name],
          CREATED        AS created,
          LAST_ALTERED   AS lastModified
        FROM INFORMATION_SCHEMA.ROUTINES
        WHERE ROUTINE_TYPE = 'PROCEDURE'
          ${schemaFilter}
        ORDER BY ROUTINE_SCHEMA, ROUTINE_NAME
      `;
      const result = await request.query(query);
      return {
        success: true,
        message: `Found ${result.recordset.length} stored procedure(s)`,
        procedures: result.recordset,
      };
    } catch (error) {
      console.error("Error listing procedures:", error);
      return {
        success: false,
        message: `Failed to list procedures: ${error}`,
      };
    }
  }
}
