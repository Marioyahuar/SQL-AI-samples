import sql from "mssql";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { getReadonly } from "../connectionManager.js";

export class DropTableTool implements Tool {
  [key: string]: any;
  name = "drop_table";
  description = "Drops a table from the MSSQL Database.";
  inputSchema = {
    type: "object",
    properties: {
      tableName: { type: "string", description: "Name of the table to drop" },
      connection: {
        type: "string",
        description: "Name of the SQL connection to use, as defined in connections.json. Defaults to the configured default connection."
      },
    },
    required: ["tableName"],
  } as any;

  async run(params: any, pool: sql.ConnectionPool) {
    try {
      const { tableName, connection } = params;

      if (getReadonly(connection)) {
        return {
          success: false,
          message: `Connection '${connection || "default"}' is readonly. Drop table operations are not allowed.`,
          error: "READONLY_CONNECTION",
        };
      }

      // Basic validation to prevent SQL injection
      if (!/^[\w\d_]+$/.test(tableName)) {
        throw new Error("Invalid table name.");
      }
      const query = `DROP TABLE [${tableName}]`;
      await pool.request().query(query);
      return {
        success: true,
        message: `Table '${tableName}' dropped successfully.`
      };
    } catch (error) {
      console.error("Error dropping table:", error);
      return {
        success: false,
        message: `Failed to drop table: ${error}`
      };
    }
  }
}