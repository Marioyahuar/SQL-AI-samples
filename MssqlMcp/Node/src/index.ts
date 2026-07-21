#!/usr/bin/env node

// External imports
import * as dotenv from "dotenv";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Internal imports
import { UpdateDataTool } from "./tools/UpdateDataTool.js";
import { InsertDataTool } from "./tools/InsertDataTool.js";
import { ReadDataTool } from "./tools/ReadDataTool.js";
import { CreateTableTool } from "./tools/CreateTableTool.js";
import { CreateIndexTool } from "./tools/CreateIndexTool.js";
import { ListTableTool } from "./tools/ListTableTool.js";
import { DropTableTool } from "./tools/DropTableTool.js";
import { DescribeTableTool } from "./tools/DescribeTableTool.js";
import { ListProceduresTool } from "./tools/ListProceduresTool.js";
import { DescribeProcedureTool } from "./tools/DescribeProcedureTool.js";
import { CreateProcedureTool } from "./tools/CreateProcedureTool.js";
import { ExecuteProcedureTool } from "./tools/ExecuteProcedureTool.js";
import { ListConnectionsTool } from "./tools/ListConnectionsTool.js";
import { getPool } from "./connectionManager.js";

const updateDataTool = new UpdateDataTool();
const insertDataTool = new InsertDataTool();
const readDataTool = new ReadDataTool();
const createTableTool = new CreateTableTool();
const createIndexTool = new CreateIndexTool();
const listTableTool = new ListTableTool();
const dropTableTool = new DropTableTool();
const describeTableTool = new DescribeTableTool();
const listProceduresTool = new ListProceduresTool();
const describeProcedureTool = new DescribeProcedureTool();
const createProcedureTool = new CreateProcedureTool();
const executeProcedureTool = new ExecuteProcedureTool();
const listConnectionsTool = new ListConnectionsTool();

const server = new Server(
  {
    name: "mssql-mcp-server",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

// Request handlers

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    insertDataTool,
    readDataTool,
    describeTableTool,
    updateDataTool,
    createTableTool,
    createIndexTool,
    dropTableTool,
    listTableTool,
    listProceduresTool,
    describeProcedureTool,
    createProcedureTool,
    executeProcedureTool,
    listConnectionsTool,
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  // list_connections needs no DB pool
  if (name === listConnectionsTool.name) {
    const result = await listConnectionsTool.run(args);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }

  let pool;
  try {
    const connectionName = args && typeof args.connection === "string" ? args.connection : undefined;
    pool = await getPool(connectionName);
  } catch (error) {
    return {
      content: [{ type: "text", text: `Error resolving SQL connection: ${error}` }],
      isError: true,
    };
  }

  try {
    let result;
    switch (name) {
      case insertDataTool.name:
        result = await insertDataTool.run(args, pool);
        break;
      case readDataTool.name:
        result = await readDataTool.run(args, pool);
        break;
      case updateDataTool.name:
        result = await updateDataTool.run(args, pool);
        break;
      case createTableTool.name:
        result = await createTableTool.run(args, pool);
        break;
      case createIndexTool.name:
        result = await createIndexTool.run(args, pool);
        break;
      case listTableTool.name:
        result = await listTableTool.run(args, pool);
        break;
      case dropTableTool.name:
        result = await dropTableTool.run(args, pool);
        break;
      case describeTableTool.name:
        if (!args || typeof args.tableName !== "string") {
          return {
            content: [{ type: "text", text: `Missing or invalid 'tableName' argument for describe_table tool.` }],
            isError: true,
          };
        }
        result = await describeTableTool.run(args as { tableName: string }, pool);
        break;
      case listProceduresTool.name:
        result = await listProceduresTool.run(args, pool);
        break;
      case describeProcedureTool.name:
        if (!args || typeof args.procedureName !== "string") {
          return {
            content: [{ type: "text", text: `Missing or invalid 'procedureName' argument for describe_procedure tool.` }],
            isError: true,
          };
        }
        result = await describeProcedureTool.run(args as { procedureName: string }, pool);
        break;
      case createProcedureTool.name:
        if (!args || typeof args.definition !== "string") {
          return {
            content: [{ type: "text", text: `Missing or invalid 'definition' argument for create_procedure tool.` }],
            isError: true,
          };
        }
        result = await createProcedureTool.run(args as { definition: string; connection?: string }, pool);
        break;
      case executeProcedureTool.name:
        if (!args || typeof args.procedureName !== "string") {
          return {
            content: [{ type: "text", text: `Missing or invalid 'procedureName' argument for execute_procedure tool.` }],
            isError: true,
          };
        }
        result = await executeProcedureTool.run(args as { procedureName: string; parameters?: Record<string, any>; connection?: string }, pool);
        break;
      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    return {
      content: [{ type: "text", text: `Error occurred: ${error}` }],
      isError: true,
    };
  }
});

// Server startup
async function runServer() {
  try {
    const transport = new StdioServerTransport();
    await server.connect(transport);
  } catch (error) {
    console.error("Fatal error running server:", error);
    process.exit(1);
  }
}

runServer().catch((error) => {
  console.error("Fatal error running server:", error);
  process.exit(1);
});
