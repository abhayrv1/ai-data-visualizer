import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "./__fixtures__/pagila-schema.json";
import { compileIntent, escapeLike } from "./compiler";
import { QueryIntent, type QueryIntentInput } from "./schema";
import { validateIntent } from "./validator";

/** Joins, HAVING, IN / NOT IN, BETWEEN, text search. */

const schema = fixture as DatabaseSchema;
const compile = (input: QueryIntentInput) => compileIntent(QueryIntent.parse(input), schema);
const issuesFor = (input: QueryIntentInput) =>
  validateIntent(QueryIntent.parse(input), schema).map((i) => `${i.path.join(".")}: ${i.message}`);

describe("joins", () => {
  it("compiles revenue per category with the FK path and qualified columns", () => {
    const q = compile({
      table: "payment",
      joins: ["rental", "inventory", "film", "film_category", "category"],
      select: [
        { table: "category", column: "name", alias: "category" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      groupBy: [{ table: "category", column: "name" }],
      orderBy: [{ field: "revenue", direction: "desc" }]
    });

    expect(q.text).toBe(
      [
        `SELECT "category"."name" AS "category", sum("payment"."amount") AS "revenue"`,
        `FROM "public"."payment" AS "payment"`,
        `JOIN "public"."rental" AS "rental" ON "rental"."rental_id" = "payment"."rental_id"`,
        `JOIN "public"."inventory" AS "inventory" ON "inventory"."inventory_id" = "rental"."inventory_id"`,
        `JOIN "public"."film" AS "film" ON "film"."film_id" = "inventory"."film_id"`,
        `JOIN "public"."film_category" AS "film_category" ON "film_category"."film_id" = "film"."film_id"`,
        `JOIN "public"."category" AS "category" ON "category"."category_id" = "film_category"."category_id"`,
        `GROUP BY "category"."name"`,
        `ORDER BY "revenue" DESC NULLS LAST`,
        `LIMIT $1`
      ].join("\n")
    );
    expect(q.joins).toHaveLength(5);
    expect(q.columns[0]).toMatchObject({ name: "category", sourceTable: "category", category: "text" });
  });

  it("joins tables needed only by filters", () => {
    const q = compile({
      table: "rental",
      joins: ["inventory", "film"],
      select: [{ column: "*", aggregate: "count", alias: "rentals" }],
      filters: [{ table: "film", column: "title", op: "eq", value: "ACADEMY DINOSAUR" }]
    });
    expect(q.text).toContain(`JOIN "public"."film" AS "film"`);
    expect(q.text).toContain(`WHERE "film"."title" = $1`);
    expect(q.values[0]).toBe("ACADEMY DINOSAUR");
  });

  it("keeps single-table SQL unqualified", () => {
    const q = compile({ table: "film", select: [{ column: "title" }] });
    expect(q.text).toBe(`SELECT "title" AS "title"\nFROM "public"."film"\nLIMIT $1`);
  });

  it("orders by an unselected base column with qualification when joined", () => {
    const q = compile({
      table: "film",
      joins: ["language"],
      select: [{ column: "title" }, { table: "language", column: "name", alias: "language" }],
      orderBy: [{ field: "length", direction: "desc" }]
    });
    expect(q.text).toContain(`ORDER BY "film"."length" DESC NULLS LAST`);
  });

  it("rejects unknown tables/columns on other tables, with hints", () => {
    const issues = issuesFor({
      table: "payment",
      joins: ["customr", "customer"],
      select: [{ table: "customr", column: "first_name" }, { table: "customer", column: "name" }]
    });
    expect(issues).toContainEqual(expect.stringContaining('Unknown table "customr". Did you mean "customer"?'));
    expect(issues).toContainEqual(expect.stringContaining('Column "name" does not exist in table "customer"'));
    expect(issues.join("\n")).toContain("exists in: category, language");
  });

  it("points to the right table when a column is on another table", () => {
    const [msg] = issuesFor({ table: "payment", select: [{ column: "first_name" }] });
    expect(msg).toContain('exists in: actor, customer, staff (set "table" and add it to "joins")');
  });

  it("rejects tables with no foreign keys (views)", () => {
    const [msg] = issuesFor({
      table: "film",
      joins: ["sales_by_store"],
      select: [{ column: "title" }, { table: "sales_by_store", column: "store" }]
    });
    expect(msg).toContain('"sales_by_store" has no foreign key to any table before it');
    expect(msg).toContain("no foreign keys at all");
  });

  it("rejects a skipped step and says what the table connects to", () => {
    const [msg] = issuesFor({
      table: "payment",
      joins: ["film"], // payment → film needs rental and inventory in between
      select: [{ table: "film", column: "title" }, { column: "amount", aggregate: "sum", alias: "revenue" }],
      groupBy: [{ table: "film", column: "title" }]
    });
    expect(msg).toBe(
      'joins.0: "film" has no foreign key to any table before it (payment). ' +
        "It connects to: film_actor, film_category, inventory, language. Add the table(s) in between first."
    );
  });

  it("requires every used table to be listed in joins", () => {
    const result = QueryIntent.safeParse({
      table: "payment",
      select: [{ table: "customer", column: "last_name" }]
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toContain('table "customer" is used but not joined');
  });

  it("joins in the listed order, each table connecting to the first table it has a key to", () => {
    const q = compile({
      table: "rental",
      joins: ["customer", "inventory", "film"],
      select: [{ table: "customer", column: "last_name" }, { table: "film", column: "title" }]
    });
    expect(q.text).toContain(
      [
        `JOIN "public"."customer" AS "customer" ON "customer"."customer_id" = "rental"."customer_id"`,
        `JOIN "public"."inventory" AS "inventory" ON "inventory"."inventory_id" = "rental"."inventory_id"`,
        `JOIN "public"."film" AS "film" ON "film"."film_id" = "inventory"."film_id"`
      ].join("\n")
    );
  });

  it("prefers the conventionally named foreign key (film → language uses language_id)", () => {
    const q = compile({
      table: "film",
      joins: ["language"],
      select: [{ column: "title" }, { table: "language", column: "name", alias: "language" }]
    });
    expect(q.text).toContain(`ON "language"."language_id" = "film"."language_id"`);
  });

  it("rejects a table listed twice or the base table in joins", () => {
    expect(issuesFor({ table: "payment", joins: ["customer", "customer"], select: [{ column: "amount" }] })).toEqual([
      'joins.1: "customer" is already in the query; list each table once.'
    ]);
    expect(QueryIntent.safeParse({ table: "payment", joins: ["payment"], select: [{ column: "amount" }] }).success).toBe(false);
  });
});

describe("join fan-out warnings", () => {
  const revenueBy = (extra: Partial<QueryIntentInput>) =>
    compile({
      table: "payment",
      select: [{ column: "amount", aggregate: "sum", alias: "revenue" }],
      ...extra
    } as QueryIntentInput);
  const TO_CATEGORY = ["rental", "inventory", "film", "film_category", "category"];

  it("no warning for many-to-one joins (payment → customer)", () => {
    const q = revenueBy({
      select: [
        { table: "customer", column: "last_name" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      joins: ["customer"],
      groupBy: [{ table: "customer", column: "last_name" }]
    });
    expect(q.warnings).toEqual([]);
  });

  it("grouping by the 'many' side: groups can overlap", () => {
    const q = revenueBy({
      select: [
        { table: "category", column: "name", alias: "category" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      joins: TO_CATEGORY,
      groupBy: [{ table: "category", column: "name" }]
    });
    expect(q.warnings).toEqual([expect.stringContaining("counted in more than one group")]);
  });

  it("filtering on the 'many' side only: totals can be too high", () => {
    const q = revenueBy({
      joins: TO_CATEGORY,
      filters: [{ table: "category", column: "name", op: "in", value: ["Action", "Comedy"] }]
    });
    expect(q.warnings).toEqual([expect.stringContaining("totals can be too high")]);
  });

  it("COUNT(DISTINCT), MIN and MAX are immune", () => {
    const q = compile({
      table: "payment",
      select: [
        { column: "customer_id", aggregate: "count_distinct", alias: "customers" },
        { column: "amount", aggregate: "max", alias: "biggest" }
      ],
      joins: TO_CATEGORY,
      filters: [{ table: "category", column: "name", op: "eq", value: "Action" }]
    });
    expect(q.warnings).toEqual([]);
  });
});

describe("IN / NOT IN", () => {
  it("compiles to = ANY / <> ALL with ONE array parameter", () => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [
        { column: "rating", op: "in", value: ["G", "PG"] },
        { column: "length", op: "not_in", value: [46, 47, 48] }
      ]
    });
    expect(q.text).toContain(`WHERE "rating" = ANY($1) AND "length" <> ALL($2)`);
    expect(q.values.slice(0, 2)).toEqual([["G", "PG"], [46, 47, 48]]);
  });

  it("checks every list element against the column type / enum", () => {
    const issues = issuesFor({
      table: "film",
      select: [{ column: "title" }],
      filters: [
        { column: "rating", op: "in", value: ["G", "PG13"] },
        { column: "length", op: "in", value: [90, "long"] }
      ]
    });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(/^filters\.0\.value\.1: "PG13" is not a valid value/);
    expect(issues[1]).toMatch(/^filters\.1\.value\.1: .*must be a number/);
  });
});

describe("BETWEEN", () => {
  it("compiles to BETWEEN with two parameters", () => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "length", op: "between", value: [60, 90] }]
    });
    expect(q.text).toContain(`WHERE "length" BETWEEN $1 AND $2`);
    expect(q.values.slice(0, 2)).toEqual([60, 90]);
  });

  it("is rejected on dates, with the gte/lt advice", () => {
    // Only shape-valid with numbers, so use a number tuple on a date column
    const [msg] = issuesFor({
      table: "payment",
      select: [{ column: "amount" }],
      filters: [{ column: "payment_date", op: "between", value: [1, 2] }]
    });
    expect(msg).toContain("Use gte (start) and lt (day after the end)");
  });
});

describe("text search (ILIKE)", () => {
  it.each([
    ["contains", "%love%"],
    ["starts_with", "love%"],
    ["ends_with", "%love"]
  ] as const)("%s → ILIKE %s", (op, pattern) => {
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "title", op, value: "love" }]
    });
    expect(q.text).toContain(`WHERE "title" ILIKE $1 ESCAPE '\\'`);
    expect(q.values[0]).toBe(pattern);
  });

  it("escapes LIKE wildcards in the user's text", () => {
    expect(escapeLike("100%_off\\")).toBe("100\\%\\_off\\\\");
    const q = compile({
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "title", op: "contains", value: "50%" }]
    });
    expect(q.values[0]).toBe("%50\\%%");
  });

  it("is rejected on numbers and enums", () => {
    expect(
      issuesFor({ table: "film", select: [{ column: "title" }], filters: [{ column: "length", op: "contains", value: "9" }] })[0]
    ).toContain("only works on text columns");
    expect(
      issuesFor({ table: "film", select: [{ column: "title" }], filters: [{ column: "rating", op: "contains", value: "PG" }] })[0]
    ).toContain("use eq or in");
  });
});

describe("HAVING", () => {
  it("repeats the aggregate expression (aliases aren't allowed in HAVING)", () => {
    const q = compile({
      table: "payment",
      select: [{ column: "customer_id" }, { column: "amount", aggregate: "sum", alias: "total_spent" }],
      groupBy: [{ column: "customer_id" }],
      having: [{ field: "total_spent", op: "gt", value: 300 }],
      orderBy: [{ field: "total_spent", direction: "desc" }]
    });
    expect(q.text).toContain(`GROUP BY "customer_id"\nHAVING sum("amount") > $1\nORDER BY`);
    expect(q.values).toEqual([300, 1000]);
  });

  it("needs a number for numeric aggregates", () => {
    const [msg] = issuesFor({
      table: "payment",
      select: [{ column: "customer_id" }, { column: "*", aggregate: "count", alias: "n" }],
      groupBy: [{ column: "customer_id" }],
      having: [{ field: "n", op: "gt", value: "lots" }]
    });
    expect(msg).toContain('"n" is a number');
  });

  it("accepts dates for min/max of a date column", () => {
    expect(
      issuesFor({
        table: "payment",
        select: [{ column: "customer_id" }, { column: "payment_date", aggregate: "max", alias: "last_paid" }],
        groupBy: [{ column: "customer_id" }],
        having: [{ field: "last_paid", op: "lt", value: "2023-01-01" }]
      })
    ).toEqual([]);
  });
});
