import { describe, expect, it } from "vitest";
import { quoteIdent, quoteQualified } from "./quote";

describe("quoteIdent", () => {
  it.each([
    ["film", '"film"'],
    ["Order Date", '"Order Date"'],
    ["order", '"order"'], // reserved word becomes a plain name
    ["CamelCase", '"CamelCase"'], // case preserved
    ['a"b', '"a""b"'],
    ['evil"; DROP TABLE film; --', '"evil""; DROP TABLE film; --"']
  ])("%s -> %s", (input, expected) => {
    expect(quoteIdent(input)).toBe(expected);
  });

  it("rejects empty names and NUL characters", () => {
    expect(() => quoteIdent("")).toThrow();
    expect(() => quoteIdent("a\u0000b")).toThrow();
  });

  it("quotes schema-qualified names", () => {
    expect(quoteQualified("public", "film")).toBe('"public"."film"');
  });
});
