import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { listConnectionNames, getDefaultConnectionName } from "../connectionManager.js";

export class ListConnectionsTool implements Tool {
  [key: string]: any;
  name = "list_connections";
  description =
    "Lists the configured SQL connection names from connections.json and indicates which one is the default.";
  inputSchema = {
    type: "object",
    properties: {},
    required: [],
  } as any;

  async run(_params: any) {
    try {
      return {
        success: true,
        connections: listConnectionNames(),
        default: getDefaultConnectionName(),
      };
    } catch (error) {
      console.error("Error listing connections:", error);
      return {
        success: false,
        message: `Failed to list connections: ${error}`,
      };
    }
  }
}
