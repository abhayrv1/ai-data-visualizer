import "dotenv/config";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";

/*
 * The read-only transaction must hold even for a role that CAN write. We prove it
 * with the admin (superuser) URL, which only exists for setup scripts.
 * Skipped when DATABASE_ADMIN_URL isn't set.
 */
const adminUrl = process.env.DATABASE_ADMIN_URL;

describe.skipIf(!adminUrl)("readOnlyRunner with a superuser login", async () => {
  const { readOnlyRunner } = await import("./readOnly");
  const pool = new Pool({ connectionString: adminUrl, max: 2 });
  const query = readOnlyRunner(pool);

  afterAll(() => pool.end());

  it("reads work", async () => {
    const { rows } = await query<{ n: number }>("SELECT count(*)::int AS n FROM film");
    expect(rows[0].n).toBe(1000);
  });

  it.each([
    ["UPDATE", "UPDATE film SET rental_rate = 0 WHERE film_id = 1"],
    ["DELETE", "DELETE FROM payment WHERE payment_id = 1"],
    ["CREATE", "CREATE TABLE should_not_exist (x int)"],
    ["DROP", "DROP TABLE film"]
  ])("%s is refused even for a superuser", async (_kind, sql) => {
    await expect(query(sql)).rejects.toMatchObject({ code: "25006" }); // read_only_sql_transaction
  });

  it("the data is untouched afterwards", async () => {
    const { rows } = await query<{ rate: number }>("SELECT rental_rate AS rate FROM film WHERE film_id = 1");
    expect(rows[0].rate).not.toBe(0);
  });

  it("applies the time zone and timeout per transaction", async () => {
    const tz = await query<{ TimeZone: string }>("SHOW TimeZone");
    expect(tz.rows[0].TimeZone).toBe("UTC");
    await expect(query("SELECT pg_sleep(6)")).rejects.toMatchObject({ code: "57014" }); // statement timeout
  }, 15_000);

  it("settings don't leak to the next user of the same connection", async () => {
    // Outside our transaction, the session keeps its own defaults.
    const client = await pool.connect();
    try {
      const { rows } = await client.query("SHOW statement_timeout");
      expect(rows[0].statement_timeout).not.toBe("5s");
    } finally {
      client.release();
    }
  });
});
