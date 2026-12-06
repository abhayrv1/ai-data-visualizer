import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VALID_EXAMPLES } from "./examples";

/*
 * End-to-end against the real local Pagila database (read-only role).
 * Skipped automatically when DATABASE_URL isn't set (e.g. CI without a database).
 */
const hasDatabase = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabase)("engine against live Pagila", () => {
  let runIntent: typeof import("../services/queryService").runIntent;
  let closePool: () => Promise<void>;

  beforeAll(async () => {
    // Imported lazily: connection.ts throws at import time without DATABASE_URL.
    ({ runIntent } = await import("../services/queryService"));
    ({ closePool } = await import("../database/connection"));
  });

  afterAll(async () => {
    await closePool?.();
  });

  it.each(VALID_EXAMPLES.map((e) => [e.question, e] as const))("runs: %s", async (_q, example) => {
    const result = await runIntent(example.intent);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(Object.keys(result.rows[0])).toEqual(result.columns.map((c) => c.name));
  });

  it("monthly buckets are UTC calendar months returned as 'YYYY-MM-DD' strings", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[1].intent); // revenue per month
    expect(rows[0].month).toBe("2022-01-01");
    for (const row of rows) expect(row.month).toMatch(/^\d{4}-\d{2}-01$/);
  });

  it("daily buckets stay inside the filtered month (no timezone shift)", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[6].intent); // rentals per day in June 2022
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.day).toMatch(/^2022-06-\d{2}$/);
  });

  it("counts and sums are numbers, not strings", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[1].intent);
    expect(typeof rows[0].revenue).toBe("number");
    const counts = await runIntent(VALID_EXAMPLES[0].intent); // films per rating
    expect(typeof counts.rows[0].film_count).toBe("number");
  });

  it("top-N respects LIMIT and sort order", async () => {
    const { rows, limitReached } = await runIntent(VALID_EXAMPLES[3].intent); // top 10 customers
    expect(rows).toHaveLength(10);
    expect(limitReached).toBe(true);
    const totals = rows.map((r) => r.total_paid as number);
    expect([...totals].sort((a, b) => b - a)).toEqual(totals);
  });

  it("an injection attempt in a value is just a string that matches nothing", async () => {
    const { rows } = await runIntent({
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "title", op: "eq", value: "x'; DROP TABLE film; --" }]
    });
    expect(rows).toEqual([]);
    const still = await runIntent({ table: "film", select: [{ column: "*", aggregate: "count" }] });
    expect(still.rows[0].count).toBe(1000);
  });
});
