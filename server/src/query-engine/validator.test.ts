import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "./__fixtures__/pagila-schema.json";
import { QueryIntent, type QueryIntentInput } from "./schema";
import { validateIntent } from "./validator";

const schema = fixture as DatabaseSchema;

/** Parse with Zod (shape must be valid), then return the schema-level issue messages. */
function issuesFor(input: QueryIntentInput): string[] {
  return validateIntent(QueryIntent.parse(input), schema).map(
    (i) => `${i.path.join(".")}: ${i.message}`
  );
}

describe("validateIntent — whitelist", () => {
  it("accepts a correct intent", () => {
    expect(issuesFor({ table: "film", select: [{ column: "title" }] })).toEqual([]);
  });

  it("rejects an unknown table and suggests a close match", () => {
    const [msg] = issuesFor({ table: "films", select: [{ column: "title" }] });
    expect(msg).toContain('Unknown table "films"');
    expect(msg).toContain('Did you mean "film"?');
  });

  it("does not treat Object.prototype keys as tables", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(issuesFor({ table: name, select: [{ column: "x" }] })[0]).toContain("Unknown table");
    }
  });

  it("rejects unknown columns everywhere they can appear, all at once", () => {
    const issues = issuesFor({
      table: "payment",
      select: [{ column: "amout", aggregate: "sum" }, { column: "customer" }],
      filters: [{ column: "paid_at", op: "gte", value: "2022-01-01" }],
      groupBy: [{ column: "customer" }]
    });
    expect(issues).toHaveLength(4);
    expect(issues[0]).toContain('Did you mean "amount"?');
  });

  it("is case-sensitive (names must match exactly)", () => {
    expect(issuesFor({ table: "film", select: [{ column: "Title" }] })[0]).toContain(
      'Column "Title" does not exist'
    );
  });
});

describe("validateIntent — types", () => {
  it("rejects a date bucket on a non-date column", () => {
    const issues = issuesFor({
      table: "film",
      select: [{ column: "length", bucket: "month" }, { column: "*", aggregate: "count" }],
      groupBy: [{ column: "length", bucket: "month" }]
    });
    expect(issues.join("\n")).toContain("Cannot bucket");
  });

  it("rejects sum/avg on text", () => {
    expect(
      issuesFor({ table: "film", select: [{ column: "title", aggregate: "sum" }] })[0]
    ).toContain("Cannot use sum");
  });

  it("allows min/max on dates", () => {
    expect(
      issuesFor({ table: "payment", select: [{ column: "payment_date", aggregate: "max" }] })
    ).toEqual([]);
  });

  it("rejects grouping by an array/tsvector column", () => {
    const issues = issuesFor({
      table: "film",
      select: [{ column: "special_features" }, { column: "*", aggregate: "count" }],
      groupBy: [{ column: "special_features" }]
    });
    expect(issues[0]).toContain("Cannot group by");
  });
});

describe("validateIntent — filter values", () => {
  const filter = (column: string, op: "eq" | "gt", value: string | number | boolean) =>
    issuesFor({ table: "film", select: [{ column: "title" }], filters: [{ column, op, value }] });

  it("number column needs a number", () => {
    expect(filter("length", "gt", "180")[0]).toContain("must be a number");
    expect(filter("length", "gt", 180)).toEqual([]);
  });

  it("enum column needs one of its values, and lists them", () => {
    const [msg] = filter("rating", "eq", "PG13");
    expect(msg).toContain('"PG13" is not a valid value');
    expect(msg).toContain("PG-13");
    expect(filter("rating", "eq", "PG-13")).toEqual([]);
  });

  it("date column needs an ISO date", () => {
    expect(filter("last_update", "gt", "last week")[0]).toContain("ISO date");
    expect(filter("last_update", "gt", "2022-13-45")[0]).toContain("ISO date");
    expect(filter("last_update", "gt", "2022-06-01")).toEqual([]);
    expect(filter("last_update", "gt", "2022-06-01T10:00:00Z")).toEqual([]);
  });

  it("boolean column: true/false and only eq/neq", () => {
    const base = { table: "customer", select: [{ column: "customer_id" }] };
    expect(
      issuesFor({ ...base, filters: [{ column: "activebool", op: "eq", value: "yes" }] })[0]
    ).toContain("true or false");
    expect(
      issuesFor({ ...base, filters: [{ column: "activebool", op: "gt", value: true }] })[0]
    ).toContain("Use eq/neq");
    expect(issuesFor({ ...base, filters: [{ column: "activebool", op: "eq", value: true }] })).toEqual([]);
  });

  it("array columns only allow null checks", () => {
    expect(filter("special_features", "eq", "Trailers")[0]).toContain("is_null / is_not_null");
    expect(
      issuesFor({
        table: "film",
        select: [{ column: "title" }],
        filters: [{ column: "special_features", op: "is_not_null" }]
      })
    ).toEqual([]);
  });
});

describe("validateIntent — orderBy", () => {
  it("aggregated query must order by an output name", () => {
    const [msg] = issuesFor({
      table: "film",
      select: [{ column: "rating" }, { column: "*", aggregate: "count", alias: "n" }],
      groupBy: [{ column: "rating" }],
      orderBy: [{ field: "length" }]
    });
    expect(msg).toContain("output names: rating, n");
  });

  it("non-aggregated query may order by an unselected column", () => {
    expect(
      issuesFor({ table: "film", select: [{ column: "title" }], orderBy: [{ field: "length" }] })
    ).toEqual([]);
  });
});
