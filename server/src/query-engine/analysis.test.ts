import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "./__fixtures__/pagila-schema.json";
import { compileIntent } from "./compiler";
import { periodLabel } from "./periods";
import { QueryIntent, type QueryIntentInput } from "./schema";
import { validateIntent } from "./validator";

/** Calculations, related rows (EXISTS / NOT EXISTS) and period comparisons. */

const schema = fixture as DatabaseSchema;
const NOW = new Date("2026-06-15T00:00:00Z");
const compile = (input: QueryIntentInput) => compileIntent(QueryIntent.parse(input), schema, NOW);
const issuesFor = (input: QueryIntentInput) =>
  validateIntent(QueryIntent.parse(input), schema).map((i) => `${i.path.join(".")}: ${i.message}`);
const shapeError = (input: unknown) => {
  const result = QueryIntent.safeParse(input);
  return result.success ? "" : result.error.issues.map((i) => i.message).join("\n");
};

const GAP = { op: "subtract", left: { column: "replacement_cost" }, right: { column: "rental_rate" } } as const;

describe("calculations", () => {
  it("per row, without aggregates", () => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      calculations: [{ alias: "gap", ...GAP }],
      orderBy: [{ field: "gap", direction: "desc" }]
    });
    expect(q.text).toBe(
      [
        `SELECT "title" AS "title", ("replacement_cost"::numeric - "rental_rate") AS "gap"`,
        `FROM "public"."film"`,
        `ORDER BY "gap" DESC NULLS LAST`,
        `LIMIT $1`
      ].join("\n")
    );
    expect(q.columns[1]).toEqual({ name: "gap", category: "number", sourceTable: "film", sourceColumn: "gap", calculated: true, perRow: true });
  });

  it("aggregates the per-row result", () => {
    const q = compile({ table: "film", calculations: [{ alias: "gap", ...GAP, aggregate: "avg" }] });
    expect(q.text).toContain(`SELECT avg("replacement_cost"::numeric - "rental_rate") AS "gap"`);
  });

  it("divides aggregates without integer division or division by zero", () => {
    const q = compile({
      table: "payment",
      calculations: [
        { alias: "per_customer", op: "divide", left: { column: "*", aggregate: "count" }, right: { column: "customer_id", aggregate: "count_distinct" } }
      ],
      having: [{ field: "per_customer", op: "gt", value: 3 }]
    });
    const expression = `(count(*)::numeric / NULLIF(count(DISTINCT "customer_id"), 0))`;
    expect(q.text).toContain(`SELECT ${expression} AS "per_customer"`);
    expect(q.text).toContain(`HAVING ${expression} > $1`);
  });

  it("builds on earlier steps and leaves hidden ones out of the result", () => {
    const q = compile({
      table: "film",
      calculations: [
        { alias: "gap", ...GAP, aggregate: "sum", hidden: true },
        { alias: "gap_per_film", op: "divide", left: { field: "gap" }, right: { column: "*", aggregate: "count" } }
      ]
    });
    expect(q.columns.map((c) => c.name)).toEqual(["gap_per_film"]);
    expect(q.text).toContain(`(sum("replacement_cost"::numeric - "rental_rate")::numeric / NULLIF(count(*), 0)) AS "gap_per_film"`);
  });

  it("sends numbers as parameters", () => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      calculations: [{ alias: "with_tax", op: "multiply", left: { column: "rental_rate" }, right: { value: 1.2 } }]
    });
    expect(q.text).toContain(`("rental_rate"::numeric * $1::numeric) AS "with_tax"`);
    expect(q.values).toEqual([1.2, 1000]);
  });

  it("percent of total sees every group; a condition on it goes in an outer step", () => {
    const q = compile({
      table: "film",
      select: [{ column: "rating" }],
      calculations: [{ alias: "share", op: "percent_of_total", left: { column: "*", aggregate: "count" } }],
      groupBy: [{ column: "rating" }],
      having: [{ field: "share", op: "gt", value: 20 }]
    });
    expect(q.text).toContain(`(count(*)::numeric / NULLIF(sum(count(*)) OVER (), 0) * 100) AS "share"`);
    expect(q.text).toContain(`) AS "result"\nWHERE "share" > $1\nLIMIT $2`);
    expect(q.text).not.toContain("HAVING");
    expect(q.columns[1]).toMatchObject({ unit: "percent", role: "share" });
  });

  it("days between two dates", () => {
    const q = compile({
      table: "rental",
      calculations: [
        { alias: "days", op: "days_between", left: { column: "return_date" }, right: { column: "rental_date" }, aggregate: "avg" }
      ]
    });
    expect(q.text).toContain(`avg(EXTRACT(EPOCH FROM ("return_date"::timestamp - "rental_date"::timestamp)) / 86400) AS "days"`);
    expect(q.columns[0].unit).toBe("days");
  });

  it("days since something: a date as a value, sent as a parameter", () => {
    const last = { column: "rental_date", aggregate: "max" } as const;
    const q = compile({
      table: "rental",
      select: [{ column: "customer_id" }],
      calculations: [{ alias: "days_since", op: "days_between", left: { value: "2026-12-28" }, right: last }],
      groupBy: [{ column: "customer_id" }]
    });
    expect(q.text).toContain(`EXTRACT(EPOCH FROM ($1::timestamp::timestamp - max("rental_date")::timestamp)) / 86400`);
    expect(q.values[0]).toBe("2026-12-28");
    const calc = (left: object, right: object, op = "days_between") => ({ table: "rental", calculations: [{ alias: "x", op, left, right }] });
    expect(shapeError(calc(last, last))).toContain("compares a value with itself");
    expect(issuesFor(calc({ value: "today" }, last) as QueryIntentInput)[0]).toContain("days_between needs two dates");
    expect(issuesFor(calc({ value: "2026-12-28" }, { column: "*", aggregate: "count" }, "subtract") as QueryIntentInput)[0]).toContain("subtract needs numbers");
  });

  it("never adds, averages or calculates with ids, only counts them", () => {
    const sum = (column: string) => issuesFor({ table: "payment", select: [{ column, aggregate: "sum" }] });
    expect(sum("rental_id")[0]).toContain('"rental_id" is an id'); // foreign key
    expect(sum("payment_id")[0]).toContain('"payment_id" is an id'); // primary key
    expect(sum("amount")).toEqual([]);
    const calc = (left: object) =>
      issuesFor({ table: "payment", calculations: [{ alias: "x", op: "multiply", left, right: { value: 1 }, aggregate: "sum" }] } as QueryIntentInput);
    expect(calc({ column: "rental_id" })[0]).toContain("is an id");
    expect(issuesFor({ table: "payment", select: [{ column: "rental_id", aggregate: "count_distinct" }] })).toEqual([]);
  });

  it("checks operand types and names against the schema", () => {
    const calc = (left: object, right: object, op = "subtract") =>
      issuesFor({ table: "film", select: [{ column: "title" }], calculations: [{ alias: "x", op, left, right }] } as QueryIntentInput);
    expect(calc({ column: "title" }, { column: "length" })[0]).toContain('subtract needs numbers; "title" is text');
    expect(calc({ column: "lenght" }, { value: 1 })[0]).toContain('Did you mean "length"?');
    expect(calc({ column: "last_update" }, { column: "length" })[0]).toContain('use "days_between"');
    expect(calc({ column: "length" }, { column: "last_update" }, "days_between")[0]).toContain("days_between needs two dates");
  });

  it("rejects inconsistent shapes", () => {
    const calc = (c: object) => shapeError({ table: "film", calculations: [{ alias: "x", ...c }] });
    expect(calc({ op: "add", left: { column: "length" } })).toContain('add needs "right"');
    expect(calc({ op: "add", left: { value: 1 }, right: { value: 2 } })).toContain("not only numbers");
    expect(calc({ op: "add", left: { column: "length", value: 1 }, right: { value: 2 } })).toContain("exactly one of");
    expect(calc({ op: "percent_of_total", left: { column: "length" } })).toContain("percent_of_total needs an aggregate");
    expect(shapeError({ table: "film" })).toContain("select at least one");
    expect(
      shapeError({ table: "film", calculations: [{ alias: "x", ...GAP }, { alias: "x", ...GAP }] })
    ).toContain('duplicate output name "x"');
  });

  it("refuses to multiply two totals (looks right, is far too high)", () => {
    const sum = (column: string) => ({ column, aggregate: "sum" });
    const direct = { table: "film", calculations: [{ alias: "x", op: "multiply", left: sum("length"), right: sum("rental_rate") }] };
    expect(shapeError(direct)).toContain("not the total of the products");
    const viaField = {
      table: "film",
      select: [{ ...sum("length"), alias: "minutes" }],
      calculations: [{ alias: "x", op: "multiply", left: { field: "minutes" }, right: sum("rental_rate") }]
    };
    expect(shapeError(viaField)).toContain("not the total of the products");
    // Scaling one total is fine
    expect(shapeError({ table: "film", calculations: [{ alias: "x", op: "multiply", left: sum("length"), right: { value: 2 } }] })).toBe("");
  });

  it("ignores an extra aggregate on operands that are already aggregated", () => {
    const calc = { alias: "x", op: "divide", left: { column: "length", aggregate: "sum" }, right: { column: "*", aggregate: "count" } } as const;
    const plain = compile({ table: "film", calculations: [calc] });
    const extra = compile({ table: "film", calculations: [{ ...calc, aggregate: "avg" }] });
    expect(extra.text).toBe(plain.text);
    expect(extra.columns).toEqual(plain.columns);
  });

  it("requires the tables of operands to be joined", () => {
    const input = { table: "payment", calculations: [{ alias: "x", op: "divide", left: { column: "amount", aggregate: "sum" }, right: { table: "rental", column: "rental_id", aggregate: "count" } }] };
    expect(shapeError(input)).toContain('table "rental" is used but not joined');
  });
});

describe("related rows", () => {
  it("none → NOT EXISTS along the foreign-key path", () => {
    const q = compile({ table: "film", select: [{ column: "title" }], related: [{ match: "none", joins: ["inventory", "rental"] }] });
    expect(q.text).toContain(
      `WHERE NOT EXISTS (SELECT 1 FROM "public"."inventory" AS "inventory"` +
        ` JOIN "public"."rental" AS "rental" ON "rental"."inventory_id" = "inventory"."inventory_id"` +
        ` WHERE "inventory"."film_id" = "film"."film_id")`
    );
    expect(q.warnings).toEqual([]); // EXISTS never repeats rows
  });

  it("some, with filters as parameters (default table = last in the path)", () => {
    const q = compile({
      table: "customer",
      select: [{ column: "*", aggregate: "count" }],
      filters: [{ column: "activebool", op: "eq", value: true }],
      related: [{ match: "some", joins: ["rental"], filters: [{ column: "rental_date", op: "gte", value: "2023-01-01" }] }]
    });
    expect(q.text).toContain(`WHERE "customer"."activebool" = $1 AND EXISTS (`);
    expect(q.text).toContain(`AND "rental"."rental_date" >= $2)`);
    expect(q.values).toEqual([true, "2023-01-01", 1000]);
  });

  it("starts from a joined table when the base table has no key to the path", () => {
    const q = compile({
      table: "rental",
      joins: ["customer"],
      select: [{ table: "customer", column: "last_name" }],
      related: [{ match: "none", joins: ["address", "city"] }]
    });
    expect(q.text).toContain(`"address"."address_id" = "customer"."address_id"`);
  });

  it("follows the path as written: payments of that rental, not of that customer", () => {
    const q = compile({ table: "customer", select: [{ column: "last_name" }], related: [{ match: "some", joins: ["rental", "payment"] }] });
    expect(q.text).toContain(`JOIN "public"."payment" AS "payment" ON "payment"."rental_id" = "rental"."rental_id"`);
  });

  it("explains a path that doesn't connect", () => {
    const [msg] = issuesFor({ table: "film", select: [{ column: "title" }], related: [{ match: "none", joins: ["rental"] }] });
    expect(msg).toContain('related.0.joins.0: "rental" has no foreign key to any table before it (film)');
    const [typo] = issuesFor({ table: "film", select: [{ column: "title" }], related: [{ match: "none", joins: ["inventry"] }] });
    expect(typo).toContain('Did you mean "inventory"?');
  });

  it("checks filters inside the condition against the schema", () => {
    const [msg] = issuesFor({
      table: "customer",
      select: [{ column: "last_name" }],
      related: [{ match: "none", joins: ["rental"], filters: [{ column: "rental_date", op: "gte", value: "last year" }] }]
    });
    expect(msg).toContain("related.0.filters.0.value");
  });
});

const PERIODS = {
  column: "payment_date",
  current: { from: "2024-01-01", to: "2025-01-01" },
  previous: { from: "2023-01-01", to: "2024-01-01" }
};
const REVENUE = { column: "amount", aggregate: "sum", alias: "revenue" } as const;

describe("comparePeriods", () => {
  it("compares both periods in one pass", () => {
    const q = compile({ table: "payment", select: [REVENUE], comparePeriods: PERIODS });
    const now = `"payment_date" >= $1 AND "payment_date" < $2`;
    const before = `"payment_date" >= $3 AND "payment_date" < $4`;
    expect(q.text).toBe(
      [
        `SELECT "revenue", "revenue_previous", "revenue" - "revenue_previous" AS "revenue_change", ("revenue" - "revenue_previous")::numeric / NULLIF(abs("revenue_previous"), 0) * 100 AS "revenue_change_pct"`,
        `FROM (`,
        `  SELECT COALESCE(sum("amount") FILTER (WHERE ${now}), 0) AS "revenue", COALESCE(sum("amount") FILTER (WHERE ${before}), 0) AS "revenue_previous"`,
        `  FROM "public"."payment"`,
        `  WHERE ((${now}) OR (${before}))`,
        `) AS "result"`,
        `LIMIT $5`
      ].join("\n")
    );
    expect(q.values).toEqual(["2024-01-01", "2025-01-01", "2023-01-01", "2024-01-01", 1000]);
    expect(q.columns.map((c) => [c.name, c.role, c.period])).toEqual([
      ["revenue", undefined, "2024"],
      ["revenue_previous", "previous", "2023"],
      ["revenue_change", "change", undefined],
      ["revenue_change_pct", "change_pct", undefined]
    ]);
    expect(q.warnings).toEqual([]);
  });

  it("applies the period inside ratios", () => {
    const q = compile({
      table: "payment",
      calculations: [
        { alias: "per_customer", op: "divide", left: { column: "amount", aggregate: "sum" }, right: { column: "customer_id", aggregate: "count_distinct" } }
      ],
      comparePeriods: PERIODS
    });
    expect(q.text).toContain(`count(DISTINCT "customer_id") FILTER (WHERE "payment_date" >= $3 AND "payment_date" < $4)`);
  });

  it("filters and sorts on the change", () => {
    const q = compile({
      table: "payment",
      select: [{ column: "staff_id" }, REVENUE],
      groupBy: [{ column: "staff_id" }],
      comparePeriods: PERIODS,
      having: [{ field: "revenue_change", op: "lt", value: 0 }],
      orderBy: [{ field: "revenue_change_pct" }]
    });
    expect(q.text).toContain(`WHERE "revenue" - "revenue_previous" < $5\nORDER BY "revenue_change_pct" ASC NULLS LAST`);
  });

  it("warns when the later period isn't over", () => {
    const q = compile({
      table: "payment",
      select: [REVENUE],
      comparePeriods: { column: "payment_date", current: { from: "2026-06-01", to: "2026-07-01" }, previous: { from: "2026-05-01", to: "2026-06-01" } }
    });
    expect(q.warnings).toEqual([expect.stringContaining("Jun 2026 isn't over yet")]);
  });

  it("rejects swapped periods, bad dates and non-date columns", () => {
    const issues = (p: object) => issuesFor({ table: "payment", select: [REVENUE], comparePeriods: { ...PERIODS, ...p } });
    expect(issues({ current: PERIODS.previous, previous: PERIODS.current })[0]).toContain("must be the earlier period");
    expect(issues({ current: { from: "2024-01-01", to: "2024-01-01" } })[0]).toContain('"from" must be before "to"');
    expect(issues({ current: { from: "last year", to: "2025-01-01" } })[0]).toContain("ISO date");
    expect(issues({ column: "amount" })[0]).toContain("not a date/time column");
  });

  it("points to growth when grouped by the compared date", () => {
    expect(
      shapeError({
        table: "payment",
        select: [{ column: "payment_date", bucket: "month" }, REVENUE],
        groupBy: [{ column: "payment_date", bucket: "month" }],
        comparePeriods: PERIODS
      })
    ).toContain('use "growth"');
  });
});

describe("growth", () => {
  const monthly = (extra: Partial<QueryIntentInput> = {}): QueryIntentInput => ({
    table: "payment",
    select: [{ column: "payment_date", bucket: "month", alias: "month" }, REVENUE],
    groupBy: [{ column: "payment_date", bucket: "month" }],
    growth: "previous",
    ...extra
  });

  it("looks up the period exactly one month earlier, not the previous row", () => {
    const q = compile(monthly());
    expect(q.text).toContain(`first_value(sum("amount")) OVER "earlier" AS "revenue_previous"`);
    expect(q.text).toContain(
      `WINDOW "earlier" AS (ORDER BY date_trunc('month', "payment_date")::date RANGE BETWEEN interval '1 month' PRECEDING AND interval '1 month' PRECEDING)`
    );
    expect(q.columns.find((c) => c.role === "previous")?.period).toBe("previous month");
  });

  it("reads one extra period before the requested start, then hides it", () => {
    const q = compile(monthly({ filters: [{ column: "payment_date", op: "gte", value: "2023-01-01" }], growth: "year_ago" }));
    expect(q.text).toContain(`WHERE "payment_date" >= $1::timestamptz - interval '1 year'`);
    expect(q.text).toContain(`WHERE "month" >= date_trunc('month', $1::timestamptz)::date`);
  });

  it("compares within the other groups", () => {
    const q = compile(
      monthly({
        select: [{ column: "payment_date", bucket: "month", alias: "month" }, { column: "staff_id" }, REVENUE],
        groupBy: [{ column: "payment_date", bucket: "month" }, { column: "staff_id" }]
      })
    );
    expect(q.text).toContain(`(PARTITION BY "staff_id" ORDER BY`);
  });

  it("rejects weeks against last year, and measures that aren't numbers", () => {
    const week = { column: "payment_date", bucket: "week" } as const;
    expect(shapeError({ table: "payment", select: [week, REVENUE], groupBy: [week], growth: "year_ago" })).toContain("weeks don't line up");
    const [msg] = issuesFor(monthly({ select: [{ column: "payment_date", bucket: "month" }, { column: "payment_date", aggregate: "max", alias: "last" }] }));
    expect(msg).toContain('"last" is not a number');
  });
});

describe("periodLabel", () => {
  it.each([
    ["2023-01-01", "2024-01-01", "2023"],
    ["2023-04-01", "2023-07-01", "Q2 2023"],
    ["2023-03-01", "2023-04-01", "Mar 2023"],
    ["2023-01-01", "2023-07-01", "Jan 2023 – Jun 2023"],
    ["2023-01-05", "2023-01-06", "5 Jan 2023"],
    ["2023-01-05", "2023-02-10", "5 Jan 2023 – 9 Feb 2023"]
  ])("%s to %s → %s", (from, to, label) => expect(periodLabel(from, to)).toBe(label));
});
