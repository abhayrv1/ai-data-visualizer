import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VALID_EXAMPLES } from "./examples";

/*
 * End-to-end against the real local Pagila database (read-only role).
 * Skipped automatically when DATABASE_URL isn't set (e.g. CI without a database).
 */
const hasDatabase = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabase)("engine against live Pagila", () => {
  let runIntent: (intent: unknown) => ReturnType<typeof import("../services/queryService").runIntent>;
  let closePool: () => Promise<void>;

  beforeAll(async () => {
    // Imported lazily: connection.ts throws at import time without DATABASE_URL.
    const service = await import("../services/queryService");
    const registry = await import("../database/registry");
    ({ closePool } = await import("../database/connection"));
    const demo = registry.registerDemoConnection();
    runIntent = (intent) => service.runIntent(intent, demo);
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

  it("flags results cut off by the default row cap", async () => {
    const { rows, limitReached } = await runIntent({ table: "rental", select: [{ column: "rental_id" }] });
    expect(rows).toHaveLength(1000); // 51,805 rentals, capped
    expect(limitReached).toBe(true);
  });

  it("top-N respects LIMIT and sort order", async () => {
    const { rows, limitReached } = await runIntent(VALID_EXAMPLES[3].intent); // top 10 customers
    expect(rows).toHaveLength(10);
    // "top 10" asked for 10 rows: that is the answer, not a cut-off result
    expect(limitReached).toBe(false);
    const totals = rows.map((r) => r.total_paid as number);
    expect([...totals].sort((a, b) => b - a)).toEqual(totals);
  });

  it("join fan-out is detected and explained (films can have several categories)", async () => {
    const byCategory = await runIntent(VALID_EXAMPLES[10].intent); // revenue per category, 5 joins
    expect(byCategory.rows).toHaveLength(16);
    const total = await runIntent({ table: "payment", select: [{ column: "amount", aggregate: "sum", alias: "t" }] });
    const sum = byCategory.rows.reduce((acc, r) => acc + (r.revenue as number), 0);

    // In this Pagila, a film can be in up to 3 categories, so a payment appears in
    // several category groups: the groups add up to MORE than total revenue...
    expect(sum).toBeGreaterThan(total.rows[0].t as number);
    // ...and the engine says so instead of letting the user assume they add up.
    expect(byCategory.warnings).toHaveLength(1);
    expect(byCategory.warnings[0]).toContain("can be counted in more than one group");
    // A single-table query has no such caveat
    expect(total.warnings).toEqual([]);
  });

  it("IN works with enum columns (array parameter typed from the column)", async () => {
    const { rows } = await runIntent({
      table: "film",
      select: [{ column: "rating" }, { column: "*", aggregate: "count", alias: "n" }],
      filters: [{ column: "rating", op: "in", value: ["G", "PG"] }],
      groupBy: [{ column: "rating" }]
    });
    expect(rows.map((r) => r.rating).sort()).toEqual(["G", "PG"]);
  });

  it("text search treats % in the user's text literally", async () => {
    const literal = await runIntent({
      table: "film",
      select: [{ column: "*", aggregate: "count", alias: "n" }],
      filters: [{ column: "title", op: "contains", value: "%" }]
    });
    expect(literal.rows[0].n).toBe(0); // no title contains a % sign (unescaped, it would match all 1000)
    const love = await runIntent(VALID_EXAMPLES[16].intent);
    for (const r of love.rows) expect(String(r.title)).toMatch(/love/i);
  });

  it("HAVING keeps only groups that pass the condition", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[14].intent); // customers who spent > $300
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.total_spent as number).toBeGreaterThan(300);
  });

  it("monthly growth starts with the month before the requested range, and hides it", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[25].intent); // rentals month over month, 2023
    expect(rows).toHaveLength(12);
    expect(rows[0]).toMatchObject({ month: "2023-01-01" });
    const december = await runIntent({
      table: "rental",
      select: [{ column: "*", aggregate: "count", alias: "n" }],
      filters: [
        { column: "rental_date", op: "gte", value: "2022-12-01" },
        { column: "rental_date", op: "lt", value: "2023-01-01" }
      ]
    });
    expect(rows[0].rentals_previous).toBe(december.rows[0].n);
    for (let i = 1; i < 12; i++) expect(rows[i].rentals_previous).toBe(rows[i - 1].rentals);
  });

  it("a gap in the data gives no previous value, not the wrong month", async () => {
    const { rows } = await runIntent({
      table: "rental",
      select: [{ column: "rental_date", bucket: "day", alias: "day" }, { column: "*", aggregate: "count", alias: "n" }],
      groupBy: [{ column: "rental_date", bucket: "day" }],
      growth: "previous",
      orderBy: [{ field: "day" }]
    });
    const day = (v: unknown) => Date.parse(v as string) / 86_400_000;
    let gaps = 0;
    for (let i = 1; i < rows.length; i++) {
      const consecutive = day(rows[i].day) - day(rows[i - 1].day) === 1;
      if (!consecutive) gaps++;
      expect(rows[i].n_previous).toBe(consecutive ? rows[i - 1].n : null);
    }
    expect(gaps).toBeGreaterThan(0); // the data really has missing days
  });

  it("films with and without rentals add up to all films", async () => {
    const count = async (match: string) =>
      (await runIntent({ table: "film", select: [{ column: "*", aggregate: "count", alias: "n" }], related: [{ match, joins: ["inventory", "rental"] }] })).rows[0].n as number;
    expect((await count("none")) + (await count("some"))).toBe(1000);
  });

  it("shares add up to 100%", async () => {
    const { rows } = await runIntent(VALID_EXAMPLES[20].intent);
    expect(rows.reduce((acc, r) => acc + (r.percent_of_films as number), 0)).toBeCloseTo(100, 6);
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
