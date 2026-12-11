import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { parse as parseConnectionString } from "pg-connection-string";
import { pool as demoPool } from "./connection";
import { readOnlyRunner, type RunQuery } from "./readOnly";
import { createSchemaCache, type GetSchema } from "./schema-cache";
import type { DatabaseSchema } from "./schema-types";

/*
 * Every database the app can query, keyed by an id.
 *
 *  - "demo": the sample database from DATABASE_URL (our own read-only role).
 *  - Databases users connect: one small pg Pool each, created when they connect.
 *
 * Credentials are SESSION-ONLY: they live in this process's memory (inside the
 * Pool's config) and are never written to disk, logged, or sent back to the
 * browser. A server restart forgets them and the user connects again. That avoids
 * key management entirely; the trade-off is re-entering credentials after a restart.
 *
 * There are no user accounts yet, so the id IS the access token: 144 random bits,
 * only ever given to the browser that created the connection, and never listed.
 */

export const DEMO_CONNECTION_ID = "demo";

/** Close a user connection after this long without use (frees its pool). */
export const IDLE_TTL_MS = 2 * 60 * 60 * 1000;
/** Upper bound on open user connections, so one server can't be exhausted. */
export const MAX_USER_CONNECTIONS = 20;

export interface ConnectionInfo {
  database: string;
  user: string;
  host: string;
  port: number;
  schemaName: string;
}

export interface DbConnection {
  id: string;
  kind: "demo" | "user";
  /** Safe to show: "user@host:port/database" — never contains the password. */
  label: string;
  info: ConnectionInfo;
  /** Run one query in a read-only transaction on this database. */
  query: RunQuery;
  /** Cached schema of this database. */
  getSchema: GetSchema;
  createdAt: number;
  lastUsedAt: number;
  /** Close the pool. */
  close: () => Promise<void>;
}

const connections = new Map<string, DbConnection>();

export function assertCapacity(): void {
  if (userConnectionCount() >= MAX_USER_CONNECTIONS) throw new TooManyConnectionsError();
}

export class TooManyConnectionsError extends Error {
  constructor() {
    super("Too many open database connections on this server. Try again later.");
    this.name = "TooManyConnectionsError";
  }
}

export function labelFor(info: Pick<ConnectionInfo, "user" | "host" | "port" | "database">): string {
  return `${info.user}@${info.host}:${info.port}/${info.database}`;
}

function makeConnection(
  id: string,
  kind: DbConnection["kind"],
  pool: Pool,
  info: ConnectionInfo,
  initialSchema?: DatabaseSchema
): DbConnection {
  const query = readOnlyRunner(pool);
  const now = Date.now();
  let closing: Promise<void> | null = null;
  return {
    id,
    kind,
    label: labelFor(info),
    info,
    query,
    getSchema: createSchemaCache(query, info.schemaName, initialSchema),
    createdAt: now,
    lastUsedAt: now,
    close: () => (closing ??= pool.end())
  };
}

/** Register the sample database (called once at startup). */
export function registerDemoConnection(): DbConnection {
  // The Pool only keeps the raw connection string; parse it for the label.
  const parsed = parseConnectionString(process.env.DATABASE_URL ?? "");
  const connection = makeConnection(DEMO_CONNECTION_ID, "demo", demoPool, {
    database: parsed.database ?? "",
    user: parsed.user ?? "",
    host: parsed.host ?? "localhost",
    port: Number(parsed.port ?? 5432),
    schemaName: "public"
  });
  connections.set(DEMO_CONNECTION_ID, connection);
  return connection;
}

/** Add a user's database. The pool must already be tested (see connectionService). */
export function registerUserConnection(pool: Pool, info: ConnectionInfo, schema?: DatabaseSchema): DbConnection {
  if (userConnectionCount() >= MAX_USER_CONNECTIONS) throw new TooManyConnectionsError();
  const id = randomBytes(18).toString("base64url");
  const connection = makeConnection(id, "user", pool, info, schema);
  connections.set(id, connection);
  return connection;
}

/** Look up a connection and mark it as used (for idle eviction). */
export function getConnection(id: string): DbConnection | undefined {
  const connection = connections.get(id);
  if (connection) connection.lastUsedAt = Date.now();
  return connection;
}

export function getDemoConnection(): DbConnection {
  const demo = connections.get(DEMO_CONNECTION_ID);
  if (!demo) throw new Error("Demo connection not registered");
  return demo;
}

/** Disconnect a user database. The demo connection can't be removed. */
export async function removeConnection(id: string): Promise<boolean> {
  const connection = connections.get(id);
  if (!connection || connection.kind === "demo") return false;
  connections.delete(id);
  await connection.close().catch(() => undefined);
  return true;
}

function userConnectionCount(): number {
  let n = 0;
  for (const c of connections.values()) if (c.kind === "user") n++;
  return n;
}

/** Close user connections idle for longer than IDLE_TTL_MS. Returns how many. */
export async function evictIdleConnections(now = Date.now()): Promise<number> {
  const idle = [...connections.values()].filter((c) => c.kind === "user" && now - c.lastUsedAt > IDLE_TTL_MS);
  await Promise.all(idle.map((c) => removeConnection(c.id)));
  return idle.length;
}

let evictionTimer: NodeJS.Timeout | null = null;

export function startIdleEviction(intervalMs = 5 * 60 * 1000): void {
  if (evictionTimer) return;
  evictionTimer = setInterval(() => {
    evictIdleConnections().then((n) => n > 0 && console.log(`Closed ${n} idle database connection(s)`));
  }, intervalMs);
  evictionTimer.unref(); // never keeps the process alive on its own
}

/** Shutdown: close every user pool (the demo pool is closed by closePool()). */
export async function closeUserConnections(): Promise<void> {
  if (evictionTimer) clearInterval(evictionTimer);
  const users = [...connections.values()].filter((c) => c.kind === "user");
  await Promise.all(users.map((c) => removeConnection(c.id)));
}
