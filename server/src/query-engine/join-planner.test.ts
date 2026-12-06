import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "./__fixtures__/pagila-schema.json";
import { MAX_JOIN_HOPS, planJoins } from "./join-planner";

const schema = fixture as DatabaseSchema;

function path(base: string, targets: string[]) {
  const result = planJoins(schema, base, targets);
  if (!result.ok) throw new Error(`unreachable: ${result.unreachable.join(", ")}`);
  return result.plan.steps;
}

describe("planJoins (BFS over foreign keys)", () => {
  it("needs no joins for the base table alone", () => {
    expect(path("film", ["film"])).toEqual([]);
  });

  it("joins a direct neighbour along its foreign key", () => {
    expect(path("payment", ["customer"])).toEqual([
      {
        table: "customer",
        joinedTo: "payment",
        columns: ["customer_id"],
        joinedToColumns: ["customer_id"],
        via: "payment_customer_id_fkey",
        fansOut: false // many payments → one customer: no row multiplication
      }
    ]);
  });

  it("marks one-to-many steps as fanning out", () => {
    const steps = path("payment", ["category"]);
    const fanning = steps.filter((s) => s.fansOut).map((s) => s.table);
    // film → film_category is one-to-many; every other step is many-to-one
    expect(fanning).toEqual(["film_category"]);
  });

  it("finds the shortest multi-hop path: payment → … → category (5 joins)", () => {
    expect(path("payment", ["category"]).map((s) => `${s.joinedTo}→${s.table}`)).toEqual([
      "payment→rental",
      "rental→inventory",
      "inventory→film",
      "film→film_category",
      "film_category→category"
    ]);
  });

  it("follows foreign keys in both directions", () => {
    // category is the PK side; film_category points to it
    expect(path("category", ["film"]).map((s) => s.table)).toEqual(["film_category", "film"]);
  });

  it("shares common prefixes: each table is joined once", () => {
    const steps = path("payment", ["country", "store"]);
    const tables = steps.map((s) => s.table);
    expect(new Set(tables).size).toBe(tables.length);
    expect(tables).toContain("customer");
    // parents always come before children
    const seen = new Set(["payment"]);
    for (const s of steps) {
      expect(seen.has(s.joinedTo)).toBe(true);
      seen.add(s.table);
    }
  });

  it("prefers the conventionally named FK when two lead to the same table", () => {
    // film.language_id and film.original_language_id both reference language
    const [step] = path("film", ["language"]);
    expect(step.joinedToColumns).toEqual(["language_id"]);
  });

  it("reports tables with no foreign-key path (views have no FKs)", () => {
    expect(planJoins(schema, "film", ["sales_by_store"])).toEqual({
      ok: false,
      unreachable: ["sales_by_store"]
    });
  });

  it(`limits paths to ${MAX_JOIN_HOPS} joins`, () => {
    const result = planJoins(schema, "payment", ["category"]);
    expect(result.ok && result.plan.steps.length).toBeLessThanOrEqual(MAX_JOIN_HOPS);
  });
});
