import { DatabaseError, type Pool, type QueryResult, type QueryResultRow } from "pg";
import { SESSION_TIME_ZONE, STATEMENT_TIMEOUT_MS } from "./connection";

/*
 * Run ONE query inside a read-only transaction:
 *
 *   BEGIN READ ONLY;
 *   SET LOCAL statement_timeout = 5000;
 *   SET LOCAL TimeZone = 'UTC';
 *   <the query>
 *   COMMIT;
 *
 * Why, when the demo database already has a read-only role:
 *  - For a database a USER connects, we don't control the role. They may log in as
 *    an owner or even a superuser. A READ ONLY transaction refuses INSERT, UPDATE,
 *    DELETE, CREATE... for any role, and only our compiler writes the SQL inside it,
 *    so nothing can switch it off.
 *  - SET LOCAL lasts only for this transaction. That matters for connection poolers
 *    (PgBouncer, Neon's pooler) that hand the same server connection to other
 *    clients: settings can't leak to them, and poolers that reject startup
 *    parameters (`options`, `statement_timeout`) still get our timeout and time zone.
 *
 * The SET LOCAL values are constants from our code, never user input.
 */

export type RunQuery = <R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[]
) => Promise<QueryResult<R>>;

const TRANSACTION_SETUP =
  `BEGIN READ ONLY; ` +
  `SET LOCAL statement_timeout = ${Number(STATEMENT_TIMEOUT_MS)}; ` +
  `SET LOCAL TimeZone = '${SESSION_TIME_ZONE}'`;

export function readOnlyRunner(pool: Pool): RunQuery {
  return async <R extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) => {
    const client = await pool.connect();
    let broken = false;
    try {
      await client.query(TRANSACTION_SETUP);
      const result = await client.query<R>({ text, values });
      await client.query("COMMIT");
      return result;
    } catch (error) {
      // A database error (bad SQL, timeout, read-only violation) leaves the socket
      // healthy: roll back and reuse it. Anything else (network drop) may not.
      broken = !(error instanceof DatabaseError);
      if (!broken) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release(broken);
    }
  };
}
