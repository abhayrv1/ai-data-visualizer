import { describe, expect, it } from "vitest";
import { compareResults, normalize } from "./compare";

describe("normalize", () => {
  it("rounds numbers to 2 decimals and keeps integers", () => {
    expect(normalize(115.27200000000001)).toBe("115.27");
    expect(normalize(42)).toBe("42");
    expect(normalize("12.50")).toBe("12.50");
    expect(normalize(null)).toBe("∅");
    expect(normalize(new Date("2022-02-01T00:00:00Z"))).toBe("2022-02-01T00:00:00.000Z");
  });
});

describe("compareResults", () => {
  const expected = [
    { name: "Action", count: 64 },
    { name: "Comedy", count: 58 }
  ];

  it("ignores column names, column order and row order", () => {
    const actual = [
      { films: 58, category: "Comedy" },
      { films: 64, category: "Action" }
    ];
    expect(compareResults(expected, actual).match).toBe(true);
  });

  it("allows extra columns", () => {
    const actual = [
      { category_id: 1, name: "Action", films: 64 },
      { category_id: 5, name: "Comedy", films: 58 }
    ];
    expect(compareResults(expected, actual).match).toBe(true);
  });

  it("fails on a different row count or a missing column", () => {
    expect(compareResults(expected, [expected[0]])).toMatchObject({ match: false, reason: "expected 2 rows, got 1" });
    expect(compareResults(expected, [{ name: "Action" }, { name: "Comedy" }]).match).toBe(false);
  });

  it("fails when values are paired with the wrong labels", () => {
    const swapped = [
      { name: "Action", count: 58 },
      { name: "Comedy", count: 64 }
    ];
    expect(compareResults(expected, swapped)).toMatchObject({ match: false });
  });

  it("checks the order of numbers only when asked", () => {
    const reversed = [...expected].reverse();
    expect(compareResults(expected, reversed).match).toBe(true);
    expect(compareResults(expected, reversed, { ordered: true }).match).toBe(false);
  });

  it("lets tied rows swap places in an ordered result", () => {
    const tied = [
      { name: "A", n: 10 },
      { name: "B", n: 10 },
      { name: "C", n: 5 }
    ];
    const actual = [tied[1], tied[0], tied[2]];
    expect(compareResults(tied, actual, { ordered: true }).match).toBe(true);
  });

  it("treats single numbers with float noise as equal", () => {
    expect(compareResults([{ avg: 115.272 }], [{ average_length: 115.27200000000001 }]).match).toBe(true);
  });

  it("matches two columns with identical values to the right places", () => {
    const exp = [
      { first: "ANN", last: "ANN", n: 1 },
      { first: "BOB", last: "LEE", n: 2 }
    ];
    const act = [
      { last_name: "LEE", first_name: "BOB", total: 2 },
      { last_name: "ANN", first_name: "ANN", total: 1 }
    ];
    expect(compareResults(exp, act).match).toBe(true);
  });
});
