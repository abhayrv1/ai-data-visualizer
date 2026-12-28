import type { ColumnInfo, DatabaseSchema, TableInfo } from "../database/schema-types";

/*
 * Describe the database to the LLM in as few tokens as possible.
 *
 * The full /api/schema JSON is ~25 KB for Pagila; this text is a fraction of that.
 * Fewer tokens = cheaper, faster, and the model pays more attention to what matters:
 * table names, column names, coarse types, enum values and primary keys.
 *
 * Example output:
 *   ## film (table, ~1,000 rows)
 *   - film_id: number, primary key
 *   - title: text
 *   - rating: text, one of: G | PG | PG-13 | R | NC-17
 *   - special_features: other (text[]), only is_null/is_not_null filters
 */

const KIND_LABEL: Record<TableInfo["kind"], string> = {
  table: "table",
  view: "view",
  materialized_view: "materialized view"
};

export function schemaToText(schema: DatabaseSchema, options: { tables?: string[] } = {}): string {
  const names = (options.tables ?? Object.keys(schema.tables)).filter((n) =>
    Object.hasOwn(schema.tables, n)
  );

  const tables = names.map((name) => tableToText(schema.tables[name])).join("\n\n");

  // Foreign keys tell the model which tables can be combined in one question.
  // (It never writes join conditions; the engine derives them from these.)
  const included = new Set(names);
  const relationships = schema.relationships
    .filter((r) => included.has(r.fromTable) && included.has(r.toTable))
    .map(
      (r) =>
        `- ${r.fromTable}.${r.fromColumns.join(",")} → ${r.toTable}.${r.toColumns.join(",")}`
    );

  return relationships.length
    ? `${tables}\n\n## Relationships (foreign keys)\n${relationships.join("\n")}`
    : tables;
}

function tableToText(table: TableInfo): string {
  const meta = [KIND_LABEL[table.kind]];
  if (table.estimatedRows > 0) meta.push(`~${table.estimatedRows.toLocaleString("en-US")} rows`);

  const header = `## ${table.name} (${meta.join(", ")})`;
  const description = table.description ? `\n${table.description}` : "";
  const lines = table.columns.map((c) => `- ${columnToText(c)}`);
  return `${header}${description}\n${lines.join("\n")}`;
}

function columnToText(col: ColumnInfo): string {
  const parts: string[] = [];

  if (col.category === "other") {
    parts.push(`${col.name}: other (${col.dataType}), only is_null/is_not_null filters`);
  } else {
    parts.push(`${col.name}: ${col.category}`);
  }
  if (col.range) parts.push(`data from ${col.range.from} to ${col.range.to}`);
  if (col.isPrimaryKey) parts.push("primary key");
  if (col.enumValues) parts.push(`one of: ${col.enumValues.join(" | ")}`);
  if (col.description) parts.push(col.description);

  return parts.join(", ");
}
