import type { ColumnCategory, DatabaseSchema } from "../database/schema-types";
import { IntentValidationError } from "./errors";
import { planJoins, type JoinStep } from "./join-planner";
import { quoteIdent, quoteQualified } from "./quote";
import { MAX_LIMIT, outputName, type QueryIntent, type SelectItem } from "./schema";
import { validateIntent } from "./validator";

/*
 * QueryIntent → parameterized SQL.
 *
 * The three rules that make this safe:
 *  1. VALUES (filter values, having values, the limit) only ever go into `values` and
 *     appear in the SQL as $1, $2, ... Postgres receives them separately from the SQL
 *     text, so a value like "'; DROP TABLE film; --" is just a weird string.
 *  2. IDENTIFIERS (table/column names) can't be parameters in SQL. They must first
 *     pass the whitelist (validateIntent: exact match with the introspected schema)
 *     and are then quoted with quoteIdent.
 *  3. KEYWORDS (aggregate functions, operators, date_trunc units, ASC/DESC) come only
 *     from the fixed lookup tables below, indexed by enum values Zod already checked.
 *     Nothing from the intent is ever copied into the SQL as-is.
 *
 * JOIN conditions come from the database's own foreign keys (join-planner.ts), never
 * from the LLM.
 */

export interface OutputColumn {
  /** Key in each result row. */
  name: string;
  /** What the value is, for chart selection. */
  category: ColumnCategory;
  sourceTable: string;
  sourceColumn: string;
  aggregate?: SelectItem["aggregate"];
  bucket?: SelectItem["bucket"];
}

export interface CompiledQuery {
  text: string;
  values: unknown[];
  columns: OutputColumn[];
  /** Tables joined to the base table, in order (empty for single-table queries). */
  joins: JoinStep[];
  /** The LIMIT actually applied (intent.limit, capped; or the default). */
  limit: number;
  /** Things the user should know about the numbers (e.g. join fan-out). */
  warnings: string[];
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

/** Escape LIKE wildcards so user text is matched literally (ESCAPE '\'). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const TEXT_PATTERN = {
  contains: (t: string) => `%${escapeLike(t)}%`,
  starts_with: (t: string) => `${escapeLike(t)}%`,
  ends_with: (t: string) => `%${escapeLike(t)}`
} as const;

/** Validate against the schema, then compile. Throws IntentValidationError on any issue. */
export function compileIntent(intent: QueryIntent, schema: DatabaseSchema): CompiledQuery {
  const issues = validateIntent(intent, schema);
  if (issues.length > 0) throw new IntentValidationError("schema", issues);

  const base = intent.table;
  const values: unknown[] = [];
  /** Add a value and return its placeholder ($1, $2, ...). */
  const param = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  // ---- joins ----
  const referenced = new Set<string>([base]);
  const note = (ref: { table?: string; column: string }) => {
    if (ref.column !== "*") referenced.add(ref.table ?? base);
  };
  intent.select.forEach(note);
  intent.filters.forEach(note);
  intent.groupBy.forEach(note);

  const plan = planJoins(schema, base, referenced);
  if (!plan.ok) {
    // validateIntent already checks reachability; this is a safety net.
    throw new IntentValidationError("schema", [{ path: ["table"], message: `Cannot join: ${plan.unreachable.join(", ")}` }]);
  }
  const joins = plan.plan.steps;
  const qualify = joins.length > 0;

  /** Column reference. Qualified ("table"."column") only when the query has joins. */
  const col = (ref: { table?: string; column: string }): string =>
    qualify ? `${quoteIdent(ref.table ?? base)}.${quoteIdent(ref.column)}` : quoteIdent(ref.column);

  const dimension = (ref: { table?: string; column: string; bucket?: SelectItem["bucket"] }) =>
    ref.bucket ? `date_trunc(${BUCKET_UNIT[ref.bucket]}, ${col(ref)})::date` : col(ref);

  const selectExpression = (item: SelectItem): string => {
    if (!item.aggregate) return dimension(item);
    const inner = item.column === "*" ? "*" : col(item);
    return AGGREGATE_SQL[item.aggregate](inner);
  };

  // ---- SELECT ----
  const selectSql = intent.select.map((item) => `${selectExpression(item)} AS ${quoteIdent(outputName(item))}`);

  // ---- FROM + JOIN ----
  // Each table appears once and is aliased by its own (quoted) name.
  const tableSql = (name: string) =>
    qualify ? `${quoteQualified(schema.schemaName, name)} AS ${quoteIdent(name)}` : quoteQualified(schema.schemaName, name);

  const joinSql = joins.map((step) => {
    const on = step.columns
      .map((c, i) => `${quoteIdent(step.table)}.${quoteIdent(c)} = ${quoteIdent(step.joinedTo)}.${quoteIdent(step.joinedToColumns[i])}`)
      .join(" AND ");
    // INNER JOIN: rows without a match are dropped (e.g. a payment with no rental).
    return `JOIN ${tableSql(step.table)} ON ${on}`;
  });

  // ---- WHERE (all filters ANDed) ----
  const whereSql = intent.filters.map((f) => {
    const c = col(f);
    switch (f.op) {
      case "is_null":
        return `${c} IS NULL`;
      case "is_not_null":
        return `${c} IS NOT NULL`;
      case "in":
        // One array parameter for the whole list: Postgres infers its type from the column.
        return `${c} = ANY(${param(f.value)})`;
      case "not_in":
        return `${c} <> ALL(${param(f.value)})`;
      case "between":
        return `${c} BETWEEN ${param(f.value[0])} AND ${param(f.value[1])}`;
      case "contains":
      case "starts_with":
      case "ends_with":
        return `${c} ILIKE ${param(TEXT_PATTERN[f.op](f.value))} ESCAPE '\\'`;
      default:
        return `${c} ${COMPARISON_SQL[f.op]} ${param(f.value)}`;
    }
  });

  // ---- GROUP BY ----
  // Same expression builder as SELECT, so the text matches exactly and Postgres
  // recognizes e.g. date_trunc('month', "payment_date")::date as the grouped expression.
  const groupBySql = intent.groupBy.map((g) => dimension(g));

  // ---- HAVING ----
  // Postgres doesn't allow output aliases in HAVING, so repeat the aggregate expression.
  const havingSql = intent.having.map((h) => {
    const item = intent.select.find((s) => s.aggregate && outputName(s) === h.field)!;
    return `${selectExpression(item)} ${COMPARISON_SQL[h.op]} ${param(h.value)}`;
  });

  // ---- ORDER BY ----
  const outputs = new Set(intent.select.map(outputName));
  const orderBySql = intent.orderBy.map((o) => {
    // An output name refers to the SELECT alias; otherwise (non-aggregated only,
    // enforced by the validator) it's a base-table column.
    const target = outputs.has(o.field) ? quoteIdent(o.field) : col({ column: o.field });
    // NULLS LAST in both directions: Postgres puts NULLs *first* for DESC, which
    // would make "top 10 by revenue" start with rows that have no revenue.
    return `${target} ${o.direction === "desc" ? "DESC" : "ASC"} NULLS LAST`;
  });

  // ---- LIMIT (always present) ----
  const limit = Math.min(intent.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

  const lines = [`SELECT ${selectSql.join(", ")}`, `FROM ${tableSql(base)}`, ...joinSql];
  if (whereSql.length) lines.push(`WHERE ${whereSql.join(" AND ")}`);
  if (groupBySql.length) lines.push(`GROUP BY ${groupBySql.join(", ")}`);
  if (havingSql.length) lines.push(`HAVING ${havingSql.join(" AND ")}`);
  if (orderBySql.length) lines.push(`ORDER BY ${orderBySql.join(", ")}`);
  lines.push(`LIMIT ${param(limit)}`);

  return {
    text: lines.join("\n"),
    values,
    columns: intent.select.map((item) => describeOutput(item, base, schema)),
    joins,
    limit,
    warnings: fanOutWarnings(intent, joins)
  };
}

/**
 * Join fan-out: walking from a "one" row to its "many" rows (film → film_category)
 * repeats the base row once per match. COUNT(*), SUM and AVG then see duplicates;
 * COUNT(DISTINCT), MIN and MAX don't care.
 *
 *  - If we GROUP BY the "many" side (revenue per category), each group is right, but
 *    a payment for a film in 2 categories is in 2 groups: groups add up to more than
 *    the overall total.
 *  - If the "many" side is only used to FILTER (revenue of films in Action OR Comedy),
 *    a payment can be counted twice in the same total: the number is too high.
 *
 * We don't silently change the query; we explain what the numbers mean.
 * (A future improvement: compile filter-only tables as EXISTS (...) semi-joins.)
 */
function fanOutWarnings(intent: QueryIntent, joins: JoinStep[]): string[] {
  const sensitive = intent.select.some(
    (s) => s.aggregate === "count" || s.aggregate === "sum" || s.aggregate === "avg"
  );
  if (!sensitive || !joins.some((j) => j.fansOut)) return [];

  const base = intent.table;
  const stepFor = new Map(joins.map((j) => [j.table, j]));
  /** Tables on the join path from the base table to `table` (inclusive). */
  const pathTo = (table: string): Set<string> => {
    const tables = new Set<string>();
    for (let t: string | undefined = table; t && t !== base; t = stepFor.get(t)?.joinedTo) tables.add(t);
    return tables;
  };

  const groupedTables = new Set<string>();
  for (const ref of [...intent.select, ...intent.groupBy]) {
    if (ref.column !== "*") for (const t of pathTo(ref.table ?? base)) groupedTables.add(t);
  }

  return joins
    .filter((j) => j.fansOut)
    .map((j) =>
      groupedTables.has(j.table)
        ? `One ${j.joinedTo} can match several ${j.table} rows, so a ${base} row can be counted in more than one group. Each group's number is correct, but adding the groups together can exceed the overall total.`
        : `${j.table} is only used to filter, and one ${j.joinedTo} can match several ${j.table} rows: a ${base} row that matches more than one of them is counted more than once, so totals can be too high.`
    );
}

function describeOutput(item: SelectItem, base: string, schema: DatabaseSchema): OutputColumn {
  const sourceTable = item.table ?? base;
  const source = schema.tables[sourceTable]?.columns.find((c) => c.name === item.column);
  let category: ColumnCategory;
  if (item.aggregate === "count" || item.aggregate === "count_distinct") category = "number";
  else if (item.aggregate === "sum" || item.aggregate === "avg") category = "number";
  else if (item.bucket) category = "datetime";
  else category = source?.category ?? "other"; // min/max keep the source type

  const out: OutputColumn = { name: outputName(item), category, sourceTable, sourceColumn: item.column };
  if (item.aggregate) out.aggregate = item.aggregate;
  if (item.bucket) out.bucket = item.bucket;
  return out;
}
