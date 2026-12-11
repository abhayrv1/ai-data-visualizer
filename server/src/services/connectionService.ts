import { DatabaseError, Pool } from "pg";
import { describeConnectError } from "../connections/connectErrors";
import { parseConnectionInput, sslOption, type ConnectionSettings } from "../connections/connectionInput";
import { assertHostAllowed } from "../connections/hostGuard";
import { QUERY_TIMEOUT_MS } from "../database/connection";
import { introspectSchema } from "../database/introspect";
import { readOnlyRunner } from "../database/readOnly";
import {
  assertCapacity,
  labelFor,
  registerUserConnection,
  type ConnectionInfo,
  type DbConnection
} from "../database/registry";
import type { DatabaseSchema } from "../database/schema-types";

/*
 * Testing and opening a user's database:
 *
 *   validate input → SSRF guard → open a small pool → probe (version, role,
 *   privileges) → read the schema → summary + warnings
 *
 * "Test" does all of that and closes the pool; "connect" keeps it in the registry.
 * Nothing here logs or returns the password.
 */

/** Connection failed for a reason the user can fix (bad password, wrong host...). */
export class ConnectFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectFailedError";
  }
}

export interface ConnectionSummary {
  database: string;
  user: string;
  host: string;
  port: number;
  schemaName: string;
  serverVersion: string;
  tableCount: number;
  viewCount: number;
  relationshipCount: number;
  /** Things to know, e.g. "this login can change data". */
  warnings: string[];
}

/** Lowest version we support: introspection uses pg_partition_root (PostgreSQL 12). */
const MIN_SERVER_VERSION = 120000;

interface ProbeRow {
  server_version: string;
  server_version_num: number;
  is_superuser: boolean;
  schema_exists: boolean;
  can_write: boolean;
}

const PROBE_SQL = `
  SELECT current_setting('server_version') AS server_version,
         current_setting('server_version_num')::int AS server_version_num,
         COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS is_superuser,
         EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS schema_exists,
         EXISTS (
           SELECT 1
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = $1
              AND c.relkind IN ('r', 'p')
              AND (has_table_privilege(c.oid, 'INSERT')
                OR has_table_privilege(c.oid, 'UPDATE')
                OR has_table_privilege(c.oid, 'DELETE'))
         ) AS can_write`;

function createPool(settings: ConnectionSettings): Pool {
  const pool = new Pool({
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    ssl: sslOption(settings.ssl),
    // Small: one person's questions. Timeouts so a dead host can't hang requests.
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 60_000,
    query_timeout: QUERY_TIMEOUT_MS,
    application_name: "ai-data-visualizer"
    // No statement_timeout / options startup parameters: connection poolers often
    // reject them. readOnlyRunner sets them per transaction instead.
  });
  // An idle client erroring must not crash the server; never log the config.
  pool.on("error", (error) => {
    console.error(`Database pool error (${settings.host}):`, (error as { code?: string }).code ?? error.message);
  });
  return pool;
}

interface Opened {
  pool: Pool;
  info: ConnectionInfo;
  schema: DatabaseSchema;
  summary: ConnectionSummary;
}

async function open(body: unknown): Promise<Opened> {
  const settings = parseConnectionInput(body); // throws ConnectionInputError
  await assertHostAllowed(settings.host); // throws HostNotAllowedError

  const pool = createPool(settings);
  const query = readOnlyRunner(pool);
  const info: ConnectionInfo = {
    database: settings.database,
    user: settings.user,
    host: settings.host,
    port: settings.port,
    schemaName: settings.schemaName
  };

  try {
    const { rows } = await query<ProbeRow>(PROBE_SQL, [settings.schemaName]);
    const probe = rows[0];

    if (probe.server_version_num < MIN_SERVER_VERSION) {
      throw new ConnectFailedError(`PostgreSQL ${probe.server_version} is too old. Version 12 or newer is required.`);
    }
    if (!probe.schema_exists) {
      throw new ConnectFailedError(`There's no schema called "${settings.schemaName}" in this database.`);
    }

    const schema = await introspectSchema(query, settings.schemaName);
    const tables = Object.values(schema.tables);

    const warnings: string[] = [];
    if (probe.is_superuser) {
      warnings.push(
        "You're connected as a superuser. Every query here runs in a read-only transaction, but a dedicated read-only login is safer."
      );
    } else if (probe.can_write) {
      warnings.push(
        "This login can change data. Every query here runs in a read-only transaction, but a dedicated read-only login is safer."
      );
    }
    if (tables.length === 0) {
      warnings.push(`No tables are visible in schema "${settings.schemaName}" for this login.`);
    }

    return {
      pool,
      info,
      schema,
      summary: {
        ...info,
        serverVersion: probe.server_version,
        tableCount: tables.filter((t) => t.kind === "table").length,
        viewCount: tables.filter((t) => t.kind !== "table").length,
        relationshipCount: schema.relationships.length,
        warnings
      }
    };
  } catch (error) {
    await pool.end().catch(() => undefined);
    if (error instanceof ConnectFailedError) throw error;
    // A database error AFTER connecting (e.g. permissions on the catalog) is unusual;
    // connection failures (auth, host, SSL) are the common case.
    if (error instanceof DatabaseError && !["28P01", "28000", "3D000", "53300", "57P03"].includes(error.code ?? "")) {
      throw new ConnectFailedError("Connected, but couldn't read the database structure with this login.");
    }
    throw new ConnectFailedError(describeConnectError(error, settings));
  }
}

/** Check the details work, then close everything. */
export async function testConnection(body: unknown): Promise<ConnectionSummary> {
  const { pool, summary } = await open(body);
  await pool.end().catch(() => undefined);
  return summary;
}

/** Check the details and keep the connection open in the registry. */
export async function connectDatabase(body: unknown): Promise<{ connection: DbConnection; summary: ConnectionSummary }> {
  assertCapacity(); // fail fast, before contacting the database
  const { pool, info, schema, summary } = await open(body);
  try {
    return { connection: registerUserConnection(pool, info, schema), summary };
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
}

/** What the browser may see about a connection: never the password. */
export function publicConnection(connection: DbConnection) {
  return {
    id: connection.id,
    kind: connection.kind,
    label: connection.kind === "demo" ? "Sample database (Pagila)" : labelFor(connection.info),
    database: connection.info.database,
    schemaName: connection.info.schemaName
  };
}
