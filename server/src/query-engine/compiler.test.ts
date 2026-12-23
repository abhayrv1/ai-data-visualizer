import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "./__fixtures__/pagila-schema.json";
import { compileIntent, DEFAULT_LIMIT } from "./compiler";
import { IntentValidationError } from "./errors";
import { VALID_EXAMPLES } from "./examples";
import { QueryIntent, type QueryIntentInput } from "./schema";

const schema = fixture as DatabaseSchema;
const compile = (input: QueryIntentInput) => compileIntent(QueryIntent.parse(input), schema);

describe("compileIntent — exact SQL", () => {
  it("monthly revenue: date bucket, aggregate, group, order, limit", () => {
    const q = compile({
      table: "payment",
      select: [
        { column: "payment_date", bucket: "month", alias: "month" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      groupBy: [{ column: "payment_date", bucket: "month" }],
      orderBy: [{ field: "month", direction: "asc" }]
    });

    expect(q.text).toBe(
      [
        `SELECT date_trunc('month', "payment_date")::date AS "month", sum("amount") AS "revenue"`,
        `FROM "public"."payment"`,
        `GROUP BY date_trunc('month', "payment_date")::date`,
        `ORDER BY "month" ASC NULLS LAST`,
        `LIMIT $1`
      ].join("\n")
    );
    expect(q.values).toEqual([DEFAULT_LIMIT]);
    expect(q.columns).toEqual([
      { name: "month", category: "datetime", sourceTable: "payment", sourceColumn: "payment_date", bucket: "month" },
      { name: "revenue", category: "number", sourceTable: "payment", sourceColumn: "amount", aggregate: "sum" }
    ]);
  });

  it("filters become numbered parameters, in order", () => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [
        { column: "rating", op: "eq", value: "PG-13" },
        { column: "rental_rate", op: "lt", value: 1 },
        { column: "original_language_id", op: "is_null" }
      ],
      orderBy: [{ field: "replacement_cost", direction: "desc" }],
      limit: 50
    });

    expect(q.text).toBe(
      [
        `SELECT "title" AS "title"`,
        `FROM "public"."film"`,
        `WHERE "rating" = $1 AND "rental_rate" < $2 AND "original_language_id" IS NULL`,
        `ORDER BY "replacement_cost" DESC NULLS LAST`,
        `LIMIT $3`
      ].join("\n")
    );
    expect(q.values).toEqual(["PG-13", 1, 50]);
  });

  it("count(*), count(DISTINCT) and default output names", () => {
    const q = compile({
      table: "payment",
      select: [
        { column: "staff_id" },
        { column: "*", aggregate: "count" },
        { column: "customer_id", aggregate: "count_distinct" }
      ],
      groupBy: [{ column: "staff_id" }]
    });
    expect(q.text).toContain(
      `SELECT "staff_id" AS "staff_id", count(*) AS "count", count(DISTINCT "customer_id") AS "count_distinct_customer_id"`
    );
    expect(q.text).toContain(`GROUP BY "staff_id"`);
  });

  it("every operator maps to the right SQL", () => {
    const ops = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
    for (const [op, sql] of Object.entries(ops)) {
      const q = compile({
        table: "film",
        select: [{ column: "title" }],
        filters: [{ column: "length", op: op as keyof typeof ops, value: 100 }]
      });
      expect(q.text).toContain(`WHERE "length" ${sql} $1`);
    }
  });
});

describe("compileIntent — safety", () => {
  it("never puts filter values into the SQL text", () => {
    const evil = "x'; DROP TABLE film; --";
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "title", op: "eq", value: evil }]
    });
    expect(q.text).not.toContain("DROP");
    expect(q.text).not.toContain(evil);
    expect(q.values).toContain(evil);
  });

  it("always adds a LIMIT, capped at the maximum", () => {
    const q = compile({ table: "film", select: [{ column: "title" }] });
    expect(q.text).toMatch(/LIMIT \$\d+$/);
    expect(q.values.at(-1)).toBe(DEFAULT_LIMIT);
    expect(q.limit).toBe(DEFAULT_LIMIT);
  });

  it("throws IntentValidationError (with all issues) for names not in the schema", () => {
    try {
      compile({ table: "film", select: [{ column: "titel" }, { column: "pasword" }] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(IntentValidationError);
      const e = error as IntentValidationError;
      expect(e.stage).toBe("schema");
      expect(e.issues).toHaveLength(2);
    }
  });

  it("never executes or references tables outside the schema", () => {
    expect(() =>
      compile({ table: "pg_shadow", select: [{ column: "passwd" }] })
    ).toThrow(IntentValidationError);
  });
});

describe("compileIntent — all Phase 2 examples compile", () => {
  it.each(VALID_EXAMPLES.map((e) => [e.question, e] as const))("%s", (_q, example) => {
    const q = compile(example.intent);
    // placeholders are exactly $1..$n, matching the values array (a period's dates are
    // used several times, always through the same placeholder)
    const placeholders = [...new Set([...q.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
    expect(placeholders).toEqual(q.values.map((_, i) => i + 1));
  });
});
