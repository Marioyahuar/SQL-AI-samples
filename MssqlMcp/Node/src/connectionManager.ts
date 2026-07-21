import * as fs from "fs";
import * as path from "path";
import sql from "mssql";
import { InteractiveBrowserCredential } from "@azure/identity";

type SqlAuthConnectionConfig = {
  authMode: "sql";
  server: string;
  database: string;
  port?: number;
  user: string;
  password: string;
  trustServerCertificate?: boolean;
  connectionTimeout?: number;
  readonly?: boolean;
};

type AzureAuthConnectionConfig = {
  authMode: "azure";
  server: string;
  database: string;
  trustServerCertificate?: boolean;
  connectionTimeout?: number;
  readonly?: boolean;
};

type ConnectionConfig = SqlAuthConnectionConfig | AzureAuthConnectionConfig;

type ConnectionsFile = {
  default: string;
  connections: Record<string, ConnectionConfig>;
};

type PooledConnection = {
  pool: sql.ConnectionPool;
  authMode: "sql" | "azure";
  accessToken: string | null;
  tokenExpiresOn: Date | null;
};

const FALLBACK_DEFAULT_NAME = "default";

let cachedConnectionsFile: ConnectionsFile | null = null;
const pools: Map<string, PooledConnection> = new Map();

function resolveConnectionsFilePath(): string {
  const configuredPath = process.env.MSSQL_CONNECTIONS_FILE || "connections.json";
  return path.isAbsolute(configuredPath)
    ? configuredPath
    : path.join(process.cwd(), configuredPath);
}

function buildFallbackConnectionsFile(): ConnectionsFile {
  const authMode = (process.env.AUTH_MODE?.toLowerCase() === "sql" ? "sql" : "azure") as
    | "sql"
    | "azure";
  const trustServerCertificate = process.env.TRUST_SERVER_CERTIFICATE?.toLowerCase() === "true";
  const connectionTimeout = process.env.CONNECTION_TIMEOUT
    ? parseInt(process.env.CONNECTION_TIMEOUT, 10)
    : 30;
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 1433;
  const readonly = process.env.READONLY === "true";

  const connection: ConnectionConfig =
    authMode === "sql"
      ? {
          authMode: "sql",
          server: process.env.SERVER_NAME!,
          database: process.env.DATABASE_NAME!,
          port,
          user: process.env.USERNAME!,
          password: process.env.PASSWORD!,
          trustServerCertificate,
          connectionTimeout,
          readonly,
        }
      : {
          authMode: "azure",
          server: process.env.SERVER_NAME!,
          database: process.env.DATABASE_NAME!,
          trustServerCertificate,
          connectionTimeout,
          readonly,
        };

  return {
    default: FALLBACK_DEFAULT_NAME,
    connections: {
      [FALLBACK_DEFAULT_NAME]: connection,
    },
  };
}

function loadConnectionsFile(): ConnectionsFile {
  if (cachedConnectionsFile) {
    return cachedConnectionsFile;
  }

  const filePath = resolveConnectionsFilePath();

  if (!fs.existsSync(filePath)) {
    cachedConnectionsFile = buildFallbackConnectionsFile();
    return cachedConnectionsFile;
  }

  const raw = fs.readFileSync(filePath, "utf-8");
  const parsed = JSON.parse(raw) as ConnectionsFile;

  if (!parsed.default || !parsed.connections || !parsed.connections[parsed.default]) {
    throw new Error(
      `Invalid connections file at '${filePath}': 'default' must reference an existing entry in 'connections'.`
    );
  }

  cachedConnectionsFile = parsed;
  return cachedConnectionsFile;
}

function getConnectionConfig(connectionName: string): ConnectionConfig {
  const file = loadConnectionsFile();
  const config = file.connections[connectionName];
  if (!config) {
    throw new Error(
      `Unknown SQL connection '${connectionName}'. Configured connections: ${Object.keys(
        file.connections
      ).join(", ")}`
    );
  }
  return config;
}

async function buildSqlConfig(
  connectionConfig: ConnectionConfig
): Promise<{ config: sql.config; token: string; expiresOn: Date }> {
  const trustServerCertificate = connectionConfig.trustServerCertificate ?? false;
  const connectionTimeout = connectionConfig.connectionTimeout ?? 30;

  if (connectionConfig.authMode === "sql") {
    return {
      config: {
        server: connectionConfig.server,
        database: connectionConfig.database,
        port: connectionConfig.port ?? 1433,
        user: connectionConfig.user,
        password: connectionConfig.password,
        options: {
          encrypt: true,
          trustServerCertificate,
        },
        connectionTimeout: connectionTimeout * 1000,
      },
      token: "",
      expiresOn: new Date(Date.now() + 24 * 60 * 60 * 1000), // SQL auth doesn't expire like tokens
    };
  }

  // Azure AD authentication
  const credential = new InteractiveBrowserCredential({
    redirectUri: "http://localhost",
  });
  const accessToken = await credential.getToken("https://database.windows.net/.default");

  return {
    config: {
      server: connectionConfig.server,
      database: connectionConfig.database,
      options: {
        encrypt: true,
        trustServerCertificate,
      },
      authentication: {
        type: "azure-active-directory-access-token",
        options: {
          token: accessToken?.token!,
        },
      },
      connectionTimeout: connectionTimeout * 1000,
    },
    token: accessToken?.token!,
    expiresOn: accessToken?.expiresOnTimestamp
      ? new Date(accessToken.expiresOnTimestamp)
      : new Date(Date.now() + 30 * 60 * 1000),
  };
}

async function connectPool(connectionName: string): Promise<PooledConnection> {
  const connectionConfig = getConnectionConfig(connectionName);
  const { config, token, expiresOn } = await buildSqlConfig(connectionConfig);
  const pool = await new sql.ConnectionPool(config).connect();

  const pooled: PooledConnection = {
    pool,
    authMode: connectionConfig.authMode,
    accessToken: token || null,
    tokenExpiresOn: expiresOn,
  };
  pools.set(connectionName, pooled);
  return pooled;
}

/**
 * Resolves a connection name to a connected sql.ConnectionPool, connecting lazily
 * and reusing existing pools. For azure auth, reconnects when the token is close
 * to expiry (2-minute buffer), mirroring the original single-connection behavior.
 */
export async function getPool(connectionName?: string): Promise<sql.ConnectionPool> {
  const resolvedName = connectionName || getDefaultConnectionName();

  // Validate the name exists in config (throws a clear error otherwise)
  getConnectionConfig(resolvedName);

  const existing = pools.get(resolvedName);
  if (existing && existing.pool.connected) {
    if (existing.authMode === "sql") {
      return existing.pool;
    }
    if (
      existing.accessToken &&
      existing.tokenExpiresOn &&
      existing.tokenExpiresOn > new Date(Date.now() + 2 * 60 * 1000)
    ) {
      return existing.pool;
    }
  }

  // Close stale pool if present before reconnecting
  if (existing && existing.pool.connected) {
    try {
      await existing.pool.close();
    } catch {
      // ignore close errors, we're about to replace it
    }
  }

  const pooled = await connectPool(resolvedName);
  return pooled.pool;
}

export function listConnectionNames(): string[] {
  const file = loadConnectionsFile();
  return Object.keys(file.connections);
}

export function getDefaultConnectionName(): string {
  const file = loadConnectionsFile();
  return file.default;
}

export function getReadonly(connectionName?: string): boolean {
  const resolvedName = connectionName || getDefaultConnectionName();
  const config = getConnectionConfig(resolvedName);
  return config.readonly ?? false;
}
