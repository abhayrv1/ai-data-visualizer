import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is missing from the server .env file");
}

// Server-side limit: Postgres cancels the query itself. Kept <= the role's own
// statement_timeout (5s) so the code documents the limit and still applies on
// databases we didn't set up (Phase 7: user-supplied connections).
const STATEMENT_TIMEOUT_MS = 5000;

// Client-side safety net: stop waiting if the server/network hangs. Slightly
// larger than STATEMENT_TIMEOUT_MS so Postgres normally cancels first and we
// get its clean error (57014) instead of an abandoned, still-running query.
const QUERY_TIMEOUT_MS = STATEMENT_TIMEOUT_MS + 1000;

export const pool = new Pool({
  connectionString: databaseUrl,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: STATEMENT_TIMEOUT_MS,
  query_timeout: QUERY_TIMEOUT_MS,
  // Shows up in pg_stat_activity, so our sessions are easy to find and kill.
  application_name: "ai-data-visualizer"
});

// Without this listener, an error on an idle client (e.g. Postgres restarts)
// is an unhandled 'error' event and crashes the process.
pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error:", error);
});

/**
 * Refuse to run with a connection that can write. The read-only role is the
 * real guard; this catches the configuration mistake of pointing DATABASE_URL
 * at a privileged account (e.g. an old .env with the postgres superuser).
 */
export async function assertReadOnlyConnection(): Promise<void> {
  const { rows } = await pool.query<{
    user: string;
    is_superuser: boolean;
    read_only: string;
  }>(
    `SELECT current_user AS user,
            r.rolsuper AS is_superuser,
            current_setting('transaction_read_only') AS read_only
       FROM pg_roles r
      WHERE r.rolname = current_user`
  );

  const info = rows[0];

  if (!info) {
    throw new Error("Could not determine the current database role");
  }

  if (info.is_superuser) {
    throw new Error(
      `Refusing to start: DATABASE_URL connects as superuser "${info.user}". ` +
        "Point it at the read-only role (ai_readonly)."
    );
  }

  if (info.read_only !== "on") {
    throw new Error(
      `Refusing to start: role "${info.user}" does not default to read-only transactions. ` +
        "Run server/db/setup/readonly-role.sql or use the ai_readonly role."
    );
  }
}

let closing: Promise<void> | null = null;

/** Close all pooled connections. Safe to call more than once. */
export function closePool(): Promise<void> {
  closing ??= pool.end();
  return closing;
}
