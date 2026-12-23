import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_LIMIT, QueryIntent, outputName } from "./schema";
import { INVALID_EXAMPLES, VALID_EXAMPLES } from "./examples";

/** Flatten Zod issues into "path: message" strings so tests can search them. */
function errorText(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join("\n");
}

describe("QueryIntent — valid examples", () => {
  it("has 27 examples (10 single-table, 8 joins/advanced, 9 calculations/related/periods)", () => {
    expect(VALID_EXAMPLES).toHaveLength(27);
  });

  it.each(VALID_EXAMPLES.map((e) => [e.question, e] as const))("%s", (_q, example) => {
    const result = QueryIntent.safeParse(example.intent);
    if (!result.success) throw new Error(errorText(result.error));
    expect(result.data.table).toBe(example.intent.table);
  });
});

describe("QueryIntent — invalid examples are rejected", () => {
  it.each(INVALID_EXAMPLES.map((e) => [e.why, e] as const))("%s", (_why, example) => {
    const result = QueryIntent.safeParse(example.intent);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(errorText(result.error)).toContain(example.expectedError);
    }
  });
});

describe("QueryIntent — defaults and normalization", () => {
  it("fills optional arrays and order direction", () => {
    const parsed = QueryIntent.parse({
      table: "film",
      select: [{ column: "title" }],
      orderBy: [{ field: "title" }]
    });
    expect(parsed.filters).toEqual([]);
    expect(parsed.groupBy).toEqual([]);
    expect(parsed.orderBy).toEqual([{ field: "title", direction: "asc" }]);
    expect(parsed.limit).toBeUndefined(); // compiler applies its own default
  });

  it("accepts limit exactly at the maximum", () => {
    expect(
      QueryIntent.safeParse({ table: "film", select: [{ column: "title" }], limit: MAX_LIMIT }).success
    ).toBe(true);
  });

  it("rejects non-integer limits", () => {
    expect(
      QueryIntent.safeParse({ table: "film", select: [{ column: "title" }], limit: 10.5 }).success
    ).toBe(false);
  });

  it("allows non-identifier-looking table names (whitelisting happens in Phase 3)", () => {
    expect(
      QueryIntent.safeParse({ table: "Order Details", select: [{ column: "Unit Price" }] }).success
    ).toBe(true);
  });
});

describe("outputName", () => {
  it.each([
    [{ column: "amount", aggregate: "sum" as const }, "sum_amount"],
    [{ column: "*", aggregate: "count" as const }, "count"],
    [{ column: "payment_date", bucket: "month" as const }, "payment_date_month"],
    [{ column: "rating" }, "rating"],
    [{ column: "amount", aggregate: "sum" as const, alias: "revenue" }, "revenue"]
  ])("%o -> %s", (item, expected) => {
    expect(outputName(item)).toBe(expected);
  });
});

describe("JSON Schema export (for Gemini structured output in Phase 4)", () => {
  it("converts to JSON Schema", () => {
    const json = z.toJSONSchema(QueryIntent, { io: "input" }) as Record<string, unknown>;
    expect(json.type).toBe("object");
    expect(json).toHaveProperty("properties.table");
    expect(json).toHaveProperty("properties.select");
  });
});
