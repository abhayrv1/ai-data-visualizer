import { describe, expect, it } from "vitest";
import type { ColumnInfo, DatabaseSchema, Relationship, TableInfo } from "../database/schema-types";
import fixture from "../query-engine/__fixtures__/pagila-schema.json";
import { FULL_SCHEMA_TABLE_LIMIT, MAX_PROMPT_TABLES, selectRelevantTables, stem, tokens } from "./selectTables";

/** A big e-commerce-like schema: a few real tables plus lots of noise. */
function bigSchema(): DatabaseSchema {
  const column = (name: string): ColumnInfo => ({
    name,
    dataType: "text",
    category: "text",
    nullable: true,
    isPrimaryKey: false,
    description: null
  });
  const table = (name: string, columns: string[], rows = 100): TableInfo => ({
    name,
    kind: "table",
    estimatedRows: rows,
    description: null,
    columns: columns.map(column),
    primaryKey: []
  });

  const tables: TableInfo[] = [
    table("customers", ["customer_id", "first_name", "email", "country_id"], 50_000),
    table("countries", ["country_id", "name"], 200),
    table("orders", ["order_id", "customer_id", "ordered_at", "status"], 900_000),
    table("order_items", ["order_id", "product_id", "quantity", "unit_price"], 2_500_000),
    table("products", ["product_id", "name", "category_id", "supplier_id"], 8_000),
    table("product_categories", ["category_id", "name"], 40),
    table("suppliers", ["supplier_id", "name"], 300),
    table("invoices", ["invoice_id", "order_id", "amount"], 880_000),
    table("employees", ["employee_id", "first_name"], 400)
  ];
  for (let i = 0; i < 60; i++) tables.push(table(`audit_log_${i}`, ["id", "payload"], 10));

  const rel = (fromTable: string, fromColumn: string, toTable: string, toColumn: string): Relationship => ({
    name: `${fromTable}_${fromColumn}_fkey`,
    fromTable,
    fromColumns: [fromColumn],
    toTable,
    toColumns: [toColumn]
  });

  return {
    schemaName: "public",
    introspectedAt: "2026-01-01T00:00:00.000Z",
    tables: Object.fromEntries(tables.map((t) => [t.name, t])),
    relationships: [
      rel("customers", "country_id", "countries", "country_id"),
      rel("orders", "customer_id", "customers", "customer_id"),
      rel("order_items", "order_id", "orders", "order_id"),
      rel("order_items", "product_id", "products", "product_id"),
      rel("products", "category_id", "product_categories", "category_id"),
      rel("products", "supplier_id", "suppliers", "supplier_id"),
      rel("invoices", "order_id", "orders", "order_id")
    ]
  };
}

describe("tokens and stem", () => {
  it.each([
    ["categories", "category"],
    ["classes", "class"],
    ["orders", "order"],
    ["status", "statu"], // simple stemmer: acceptable, both sides stem the same way
    ["address", "address"]
  ])("stem(%s) = %s", (word, expected) => expect(stem(word)).toBe(expected));

  it("splits snake_case and camelCase and drops filler words", () => {
    expect(tokens("Total revenue per product_categories in OrderItems")).toEqual(["revenue", "product", "category", "order", "item"]);
  });
});

describe("selectRelevantTables", () => {
  it(`sends small schemas whole (≤ ${FULL_SCHEMA_TABLE_LIMIT} tables, e.g. Pagila)`, () => {
    const pagila = fixture as DatabaseSchema;
    expect(selectRelevantTables(pagila, "anything")).toHaveLength(Object.keys(pagila.tables).length);
  });

  it("picks the tables a question is about, plus their FK neighbours", () => {
    const picked = selectRelevantTables(bigSchema(), "Total sales per product category last year");
    expect(picked).toContain("products");
    expect(picked).toContain("product_categories");
    // neighbours needed to answer: order_items links products to orders
    expect(picked).toContain("order_items");
    expect(picked.some((t) => t.startsWith("audit_log"))).toBe(false);
    expect(picked.length).toBeLessThanOrEqual(MAX_PROMPT_TABLES);
  });

  it("finds lookup tables through relationships", () => {
    const picked = selectRelevantTables(bigSchema(), "How many customers are there in each country?");
    expect(picked.slice(0, 2).sort()).toEqual(["countries", "customers"]);
  });

  it("matches singular and plural and partial words", () => {
    expect(selectRelevantTables(bigSchema(), "average invoicing amount")).toContain("invoices");
    expect(selectRelevantTables(bigSchema(), "which supplier sells the most")).toContain("suppliers");
  });

  it("falls back to the biggest tables when nothing matches", () => {
    const picked = selectRelevantTables(bigSchema(), "Show me something interesting");
    expect(picked[0]).toBe("order_items");
    expect(picked).toHaveLength(MAX_PROMPT_TABLES);
  });

  it("is deterministic", () => {
    const q = "orders by customer";
    expect(selectRelevantTables(bigSchema(), q)).toEqual(selectRelevantTables(bigSchema(), q));
  });
});
