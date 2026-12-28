import { describe, expect, it } from "vitest";
import { addDateRanges } from "./date-ranges";
import type { RunQuery } from "./readOnly";
import type { ColumnInfo, DatabaseSchema, TableInfo } from "./schema-types";

const column = (name: string, dataType: string, category: ColumnInfo["category"]): ColumnInfo => ({
  name, dataType, category, nullable: true, isPrimaryKey: false, description: null
});
const table = (name: string, columns: ColumnInfo[], extra: Partial<TableInfo> = {}): TableInfo => ({
  name, kind: "table", estimatedRows: 10, description: null, primaryKey: [], columns, ...extra
});
const schemaOf = (...tables: TableInfo[]): DatabaseSchema => ({
  schemaName: "public", introspectedAt: "", relationships: [], tables: Object.fromEntries(tables.map((t) => [t.name, t]))
});
const answering = (reply: (sql: string) => Promise<Record<string, string | null>[]>) => {
  const seen: string[] = [];
  const query = (async (sql: string) => { seen.push(sql); return { rows: await reply(sql) }; }) as unknown as RunQuery;
  return { query, seen };
};

describe("addDateRanges", () => {
  it("reads all date columns of a table in one query, with quoted names", async () => {
    const orders = table("Order List", [column("placed", "timestamp with time zone", "datetime"), column("paid", "date", "datetime"), column("opens", "time without time zone", "datetime")]);
    const { query, seen } = answering(async () => [{ from0: "2023-01-02", to0: "2025-12-30", from1: null, to1: null }]);
    await addDateRanges(query, schemaOf(orders));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('FROM "public"."Order List"');
    expect(seen[0]).not.toContain("opens");
    expect(orders.columns.map((c) => c.range)).toEqual([{ from: "2023-01-02", to: "2025-12-30" }, undefined, undefined]);
  });

  it("skips views and huge tables", async () => {
    const date = () => [column("d", "date", "datetime")];
    const { query, seen } = answering(async () => []);
    await addDateRanges(query, schemaOf(table("v", date(), { kind: "view" }), table("big", date(), { estimatedRows: 1e9 })));
    expect(seen).toEqual([]);
  });

  it("never fails or hangs: a broken table is left out, a slow one is not waited for", async () => {
    const [ok, broken, slow] = ["ok", "broken", "slow"].map((n) => table(n, [column("d", "date", "datetime")]));
    const { query } = answering((sql) =>
      sql.includes("broken") ? Promise.reject(new Error("denied")) : sql.includes("slow") ? new Promise(() => {}) : Promise.resolve([{ from0: "2024-01-01", to0: "2024-02-01" }])
    );
    await addDateRanges(query, schemaOf(ok, broken, slow), 50);
    expect([ok, broken, slow].map((t) => t.columns[0].range?.to)).toEqual(["2024-02-01", undefined, undefined]);
  });
});
