import type { ColumnCategory, DatabaseSchema, TableInfo } from "../database/schema-types";
import { IntentValidationError } from "./errors";
import { quoteIdent, quoteQualified } from "./quote";
import { MAX_LIMIT, outputName, type QueryIntent, type SelectItem } from "./schema";
import { validateIntent } from "./validator";

/*
 * Phase 3, step 2: QueryIntent → parameterized SQL.
 *
 * The three rules that make this safe:
 *  1. VALUES (filter values, the limit) only ever go into `values` and appear in the
 *     SQL as $1, $2, ... Postgres receives them separately from the SQL text, so a
 *     value like "'; DROP TABLE film; --" is just a weird string to compare against.
 *  2. IDENTIFIERS (table/column names) can't be parameters in SQL. They must first
 *     pass the whitelist (validateIntent: exact match with the introspected schema)
 *     and are then quoted with quoteIdent.
 *  3. KEYWORDS (aggregate functions, operators, date_trunc units, ASC/DESC) come only
 *     from the fixed lookup tables below, indexed by enum values Zod already checked.
 *     Nothing from the intent is ever copied into the SQL as-is.
 */

export interface OutputColumn {
  /** Key in each result row. */
  name: string;
  /** What the value is, for chart selection (Phase 6). */
  category: ColumnCategory;
  sourceColumn: string;
  aggregate?: SelectItem["aggregate"];
  bucket?: SelectItem["bucket"];
}

export interface CompiledQuery {
  text: string;
  values: unknown[];
  columns: OutputColumn[];
  /** The LIMIT actually applied (intent.limit, capped; or the default). */
  limit: number;
}

export const DEFAULT_LIMIT = MAX_LIMIT;

const AGGREGATE_SQL = {
  count: (expr: string) => `count(${expr})`,
  count_distinct: (expr: string) => `count(DISTINCT ${expr})`,
  sum: (expr: string) => `sum(${expr})`,
  avg: (expr: string) => `avg(${expr})`,
  min: (expr: string) => `min(${expr})`,
  max: (expr: string) => `max(${expr})`
} as const;

const COMPARISON_SQL = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

/*
 * date_trunc units are written into the SQL as literals (from this fixed table),
 * not as $n parameters. Reason: Postgres treats `date_trunc($1, x)` in SELECT and
 * `date_trunc($2, x)` in GROUP BY as *different* expressions and rejects the query
 * ("must appear in the GROUP BY clause"). Literals from a whitelist are equally safe.
 *
 * ::date turns the bucket start into a plain calendar date ("2022-01-01"). The
 * session runs in UTC (see connection.ts), so buckets are UTC days/months.
 */
const BUCKET_UNIT = {
  day: "'day'",
  week: "'week'",
  month: "'month'",
  quarter: "'quarter'",
  year: "'year'"
} as const;

/** Validate against the schema, then compile. Throws IntentValidationError on any issue. */
export function compileIntent(intent: QueryIntent, schema: DatabaseSchema): CompiledQuery {
  const issues = validateIntent(intent, schema);
  if (issues.length > 0) throw new IntentValidationError("schema", issues);

  const table = schema.tables[intent.table];
  const values: unknown[] = [];
  /** Add a value and return its placeholder ($1, $2, ...). */
  const param = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  // ---- SELECT ----
  const selectSql = intent.select.map(
    (item) => `${selectExpression(item)} AS ${quoteIdent(outputName(item))}`
  );

  // ---- FROM ----
  const fromSql = quoteQualified(schema.schemaName, table.name);

  // ---- WHERE (all filters ANDed) ----
  const whereSql = intent.filters.map((f) => {
    const col = quoteIdent(f.column);
    if (!("value" in f)) return f.op === "is_null" ? `${col} IS NULL` : `${col} IS NOT NULL`;
    return `${col} ${COMPARISON_SQL[f.op]} ${param(f.value)}`;
  });

  // ---- GROUP BY ----
  // Same expression builder as SELECT, so the text matches exactly and Postgres
  // recognizes e.g. date_trunc('month', "payment_date")::date as the grouped expression.
  const groupBySql = intent.groupBy.map((g) => dimensionExpression(g.column, g.bucket));

  // ---- ORDER BY ----
  const orderBySql = intent.orderBy.map((o) => {
    // A bare name in ORDER BY resolves to a SELECT output name first, then to a table
    // column (Postgres rule). The validator already ensured it is one of the two,
    // and every SELECT item has an explicit alias, so quoting the name is enough.
    const target = quoteIdent(o.field);
    // NULLS LAST in both directions: Postgres puts NULLs *first* for DESC, which
    // would make "top 10 by revenue" start with rows that have no revenue.
    return `${target} ${o.direction === "desc" ? "DESC" : "ASC"} NULLS LAST`;
  });

  // ---- LIMIT (always present) ----
  const limit = Math.min(intent.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

  const lines = [`SELECT ${selectSql.join(", ")}`, `FROM ${fromSql}`];
  if (whereSql.length) lines.push(`WHERE ${whereSql.join(" AND ")}`);
  if (groupBySql.length) lines.push(`GROUP BY ${groupBySql.join(", ")}`);
  if (orderBySql.length) lines.push(`ORDER BY ${orderBySql.join(", ")}`);
  lines.push(`LIMIT ${param(limit)}`);

  return {
    text: lines.join("\n"),
    values,
    columns: intent.select.map((item) => describeOutput(item, table)),
    limit
  };
}

function dimensionExpression(column: string, bucket?: SelectItem["bucket"]): string {
  const col = quoteIdent(column);
  return bucket ? `date_trunc(${BUCKET_UNIT[bucket]}, ${col})::date` : col;
}

function selectExpression(item: SelectItem): string {
  if (!item.aggregate) return dimensionExpression(item.column, item.bucket);
  const inner = item.column === "*" ? "*" : quoteIdent(item.column);
  return AGGREGATE_SQL[item.aggregate](inner);
}

function describeOutput(item: SelectItem, table: TableInfo): OutputColumn {
  const source = table.columns.find((c) => c.name === item.column);
  let category: ColumnCategory;
  if (item.aggregate === "count" || item.aggregate === "count_distinct") category = "number";
  else if (item.aggregate === "sum" || item.aggregate === "avg") category = "number";
  else if (item.bucket) category = "datetime";
  else category = source?.category ?? "other"; // min/max keep the source type

  const out: OutputColumn = { name: outputName(item), category, sourceColumn: item.column };
  if (item.aggregate) out.aggregate = item.aggregate;
  if (item.bucket) out.bucket = item.bucket;
  return out;
}
