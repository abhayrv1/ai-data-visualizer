import { Pool, types } from "pg";

/*
 * ---------- How Postgres values become JavaScript values ----------
 *
 * node-pg's defaults are wrong for a charting app:
 *  - DATE '2022-01-23' becomes a JS Date at *local* midnight, which serializes
 *    to JSON as "2022-01-22T18:30:00.000Z" in India — the day shifts.
 *  - BIGINT (every COUNT) and NUMERIC (every SUM/AVG of money) come back as
 *    strings ("709", "3033.92"), because JS numbers can't hold all their values
 *    exactly. Charts need numbers.
 *
 * These parsers are global for the pg module (all pools).
 */
const PG_OID = {
  INT8: 20,
  NUMERIC: 1700,
  DATE: 1082,
  TIMESTAMP: 1114
} as const;

// Calendar dates and zone-less timestamps stay as the exact text Postgres sent
// ("2022-01-23", "2022-01-23 10:00:00"). There is no time zone to convert, so
// we must not invent one.
types.setTypeParser(PG_OID.DATE, (value) => value);
types.setTypeParser(PG_OID.TIMESTAMP, (value) => value);

// COUNT results: a number when it fits exactly, otherwise keep the string.
types.setTypeParser(PG_OID.INT8, (value) => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
});

// NUMERIC (money, averages) → JS number. Loses precision beyond ~15 significant
// digits; acceptable for charts, not for accounting.
types.setTypeParser(PG_OID.NUMERIC, (value) => Number(value));

// TIMESTAMPTZ keeps the default (JS Date = an exact instant; JSON prints it in UTC).

/**
 * Every session runs in UTC, so date_trunc('month', ts) means "the UTC month",
 * whatever time zone the Postgres server or the developer's laptop uses.
 * Without this, a server in Asia/Calcutta groups by Indian months and January's
 * bucket comes out as "2021-12-31T18:30:00Z".
 */
export const SESSION_TIME_ZONE = "UTC";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is missing from the server .env file");
}

// Server-side limit: Postgres cancels the query itself. Kept <= the role's own
// statement_timeout (5s) so the code documents the limit and still applies on
// databases we didn't set up (Phase 7: user-supplied connections).
export const STATEMENT_TIMEOUT_MS = 5000;

// Client-side safety net: stop waiting if the server/network hangs. Slightly
// larger than STATEMENT_TIMEOUT_MS so Postgres normally cancels first and we
// get its clean error (57014) instead of an abandoned, still-running query.
export const QUERY_TIMEOUT_MS = STATEMENT_TIMEOUT_MS + 1000;

export const pool = new Pool({
  connectionString: databaseUrl,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: STATEMENT_TIMEOUT_MS,
  query_timeout: QUERY_TIMEOUT_MS,
  // Shows up in pg_stat_activity, so our sessions are easy to find and kill.
  application_name: "ai-data-visualizer",
  // Startup parameter: applies to every connection before any query runs.
  options: `-c TimeZone=${SESSION_TIME_ZONE}`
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
