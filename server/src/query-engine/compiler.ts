import type { ColumnCategory, DatabaseSchema } from "../database/schema-types";
import { IntentValidationError } from "./errors";
import { checkJoinPath, checkRelatedPath, type JoinStep } from "./join-path";
import { combinesRows, comparesPeriods, comparisonNames, fieldLevels, measureNames } from "./measures";
import { growthLabel, periodLabel, PREVIOUS_INTERVAL } from "./periods";
import { quoteIdent, quoteQualified } from "./quote";
import { MAX_LIMIT, outputName, type Calculation, type Filter, type Operand, type QueryIntent, type SelectItem } from "./schema";
import { aggregateCategory, validateIntent } from "./validator";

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
 * JOIN conditions come from the database's own foreign keys (join-path.ts), never
 * from the LLM.
 *
 * Shape of the SQL: usually one SELECT. Two features need a second step, because SQL
 * can't use a result inside the query that computes it: period comparisons (change =
 * value - previous) and conditions on "percent of total". Then the SELECT becomes a
 * subquery called "result", and the outer query does the rest.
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
  /** Result of a calculation; its name is the best description. */
  calculated?: true;
  /** Calculated once per table row (not from aggregated groups). */
  perRow?: true;
  unit?: "percent" | "days";
  /** "share" = percent of total; the others are added by a period comparison. */
  role?: "share" | "previous" | "change" | "change_pct";
  /** Period this number is for, e.g. "2023" or "previous month". */
  period?: string;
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

const ARITHMETIC_SQL = { add: "+", subtract: "-", multiply: "*" } as const;

/** Validate against the schema, then compile. Throws IntentValidationError on any issue. */
export function compileIntent(intent: QueryIntent, schema: DatabaseSchema, now: Date = new Date()): CompiledQuery {
  const issues = validateIntent(intent, schema);
  if (issues.length > 0) throw new IntentValidationError("schema", issues);

  const base = intent.table;
  const values: unknown[] = [];
  /** Add a value and return its placeholder ($1, $2, ...). */
  const param = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  // ---- joins: the listed tables, connected by their foreign keys ----
  const plan = checkJoinPath(schema, base, intent.joins);
  if (!plan.ok) {
    // validateIntent already checks the join path; this is a safety net.
    throw new IntentValidationError("schema", plan.issues.map((i) => ({ path: ["joins", i.index], message: i.message })));
  }
  const joins = plan.plan.steps;
  const qualify = joins.length > 0 || intent.related.length > 0;

  /** Column reference. Qualified ("table"."column") only when several tables are involved. */
  const col = (ref: { table?: string; column: string }): string =>
    qualify ? `${quoteIdent(ref.table ?? base)}.${quoteIdent(ref.column)}` : quoteIdent(ref.column);

  const dimension = (ref: { table?: string; column: string; bucket?: SelectItem["bucket"] }) =>
    ref.bucket ? `date_trunc(${BUCKET_UNIT[ref.bucket]}, ${col(ref)})::date` : col(ref);

  /**
   * An aggregate, optionally over one period only. FILTER (WHERE ...) restricts the
   * rows a single aggregate sees, so both periods come out of one pass over the table.
   */
  const aggregate = (fn: keyof typeof AGGREGATE_SQL, inner: string, period?: string): string => {
    const call = AGGREGATE_SQL[fn](inner);
    if (!period) return call;
    const filtered = `${call} FILTER (WHERE ${period})`;
    // The sum of no rows is NULL in SQL; "sold nothing in that period" should read 0.
    return fn === "sum" ? `COALESCE(${filtered}, 0)` : filtered;
  };

  const selectExpression = (item: SelectItem, period?: string): string => {
    if (!item.aggregate) return dimension(item);
    return aggregate(item.aggregate, item.column === "*" ? "*" : col(item), period);
  };

  // ---- calculations ----
  const levels = fieldLevels(intent);
  const operandExpression = (o: Operand, period?: string): string => {
    if (o.value !== undefined) return `${param(o.value)}::${typeof o.value === "number" ? "numeric" : "timestamp"}`;
    if (o.field !== undefined) {
      const calc = intent.calculations.find((c) => c.alias === o.field);
      if (calc) return calcExpression(calc, period);
      return selectExpression(intent.select.find((s) => s.aggregate && outputName(s) === o.field)!, period);
    }
    const ref = { table: o.table, column: o.column! };
    return selectExpression({ ...ref, aggregate: o.aggregate }, period);
  };

  const calcExpression = (calc: Calculation, period?: string): string => {
    const left = operandExpression(calc.left, period);
    if (calc.op === "percent_of_total") {
      // A window over all groups: every row can see the grand total.
      return `(${left}::numeric / NULLIF(sum(${left}) OVER (), 0) * 100)`;
    }
    const right = operandExpression(calc.right!, period);
    let sql: string;
    switch (calc.op) {
      // ::numeric: exact decimals, no integer division (7 / 2 = 3) and no integer overflow.
      // NULLIF: dividing by zero gives "no value" instead of failing the whole query.
      case "divide":
        sql = `(${left}::numeric / NULLIF(${right}, 0))`;
        break;
      case "percent":
        sql = `(${left}::numeric / NULLIF(${right}, 0) * 100)`;
        break;
      case "days_between":
        // left = the later date. Works for date and timestamp columns alike.
        sql = `(EXTRACT(EPOCH FROM (${left}::timestamp - ${right}::timestamp)) / 86400)`;
        break;
      default:
        sql = `(${left}::numeric ${ARITHMETIC_SQL[calc.op]} ${right})`;
    }
    return combinesRows(calc, levels) ? aggregate(calc.aggregate!, sql.slice(1, -1), period) : sql;
  };

  // ---- FROM + JOIN ----
  // Each table appears once and is aliased by its own (quoted) name.
  const tableSql = (name: string) =>
    qualify ? `${quoteQualified(schema.schemaName, name)} AS ${quoteIdent(name)}` : quoteQualified(schema.schemaName, name);

  const onSql = (step: JoinStep) =>
    step.columns
      .map((c, i) => `${quoteIdent(step.table)}.${quoteIdent(c)} = ${quoteIdent(step.joinedTo)}.${quoteIdent(step.joinedToColumns[i])}`)
      .join(" AND ");
  // INNER JOIN: rows without a match are dropped (e.g. a payment with no rental).
  const joinSql = joins.map((step) => `JOIN ${tableSql(step.table)} ON ${onSql(step)}`);

  // ---- WHERE (all filters ANDed) ----
  const filterSql = (f: Filter, c: string): string => {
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
  };

  /** Conditions on the finished rows; only used when the query has an outer step. */
  const outerWhere: string[] = [];

  // Growth: the first period shown needs the period before it. "Monthly growth in 2023"
  // must also read December 2022, so the start date moves back inside the subquery and
  // the extra period is hidden again outside.
  const growthBucket = intent.growth ? intent.groupBy.find((g) => g.bucket) : undefined;
  const growthInterval = growthBucket
    ? intent.growth === "year_ago" ? PREVIOUS_INTERVAL.year : PREVIOUS_INTERVAL[growthBucket.bucket!]
    : "";
  const isGrowthDate = (ref: { table?: string; column: string }) =>
    growthBucket !== undefined && (ref.table ?? base) === (growthBucket.table ?? base) && ref.column === growthBucket.column;
  const growthOutput = growthBucket
    ? outputName(intent.select.find((s) => !s.aggregate && isGrowthDate(s) && s.bucket === growthBucket.bucket)!)
    : "";

  const whereSql = intent.filters.map((f) => {
    if (isGrowthDate(f) && (f.op === "gte" || f.op === "gt")) {
      const start = `${param(f.value)}::timestamptz`;
      outerWhere.push(`${quoteIdent(growthOutput)} >= date_trunc(${BUCKET_UNIT[growthBucket!.bucket!]}, ${start})::date`);
      return `${col(f)} ${COMPARISON_SQL[f.op]} ${start} - interval ${growthInterval}`;
    }
    return filterSql(f, col(f));
  });
  if (growthBucket) whereSql.push(`${col(growthBucket)} IS NOT NULL`);

  // ---- related rows: EXISTS / NOT EXISTS ----
  for (const r of intent.related) {
    const path = checkRelatedPath(schema, [base, ...intent.joins], r.joins);
    if (!path.ok) throw new IntentValidationError("schema", path.issues.map((i) => ({ path: ["related"], message: i.message })));
    const [first, ...rest] = path.steps;
    const conditions = [
      onSql(first), // links the subquery to the current row of the main query
      ...r.filters.map((f) => filterSql(f, `${quoteIdent(f.table ?? r.joins[r.joins.length - 1])}.${quoteIdent(f.column)}`))
    ];
    whereSql.push(
      `${r.match === "none" ? "NOT EXISTS" : "EXISTS"} (SELECT 1 FROM ${tableSql(first.table)}` +
        rest.map((step) => ` JOIN ${tableSql(step.table)} ON ${onSql(step)}`).join("") +
        ` WHERE ${conditions.join(" AND ")})`
    );
  }

  // ---- compared periods ----
  let currentPeriod: string | undefined;
  let previousPeriod: string | undefined;
  if (intent.comparePeriods) {
    const { current, previous } = intent.comparePeriods;
    const date = col(intent.comparePeriods);
    const range = (p: { from: string; to: string }) => `${date} >= ${param(p.from)} AND ${date} < ${param(p.to)}`;
    currentPeriod = range(current);
    previousPeriod = range(previous);
    // Only read the two periods, and leave out groups that appear in neither.
    whereSql.push(`((${currentPeriod}) OR (${previousPeriod}))`);
  }

  // ---- GROUP BY ----
  // Same expression builder as SELECT, so the text matches exactly and Postgres
  // recognizes e.g. date_trunc('month', "payment_date")::date as the grouped expression.
  const groupBySql = intent.groupBy.map((g) => dimension(g));

  // ---- SELECT ----
  const measures = new Set(measureNames(intent));
  const compares = comparesPeriods(intent);
  /** Every visible output with its SQL (for the current period, if periods are compared). */
  const outputs = [
    ...intent.select.map((item) => ({
      column: describeOutput(item, base, schema),
      sql: selectExpression(item, currentPeriod),
      // Aggregate at the previous period; for growth, a window looks it up instead.
      previous: () => selectExpression(item, previousPeriod)
    })),
    ...intent.calculations
      .filter((c) => !c.hidden)
      .map((c) => ({
        column: describeCalculation(c, intent),
        sql: calcExpression(c, currentPeriod),
        previous: () => calcExpression(c, previousPeriod)
      }))
  ];

  const as = (sql: string, name: string) => `${sql} AS ${quoteIdent(name)}`;
  const selectSql: string[] = [];
  /** Columns of the outer step, when there is one. */
  const outerSql: string[] = [];
  /** SQL of columns computed in the outer step: its own WHERE can't use their names. */
  const outerExpressions = new Map<string, string>();
  const columns: OutputColumn[] = [];
  for (const { column, sql, previous } of outputs) {
    const name = column.name;
    selectSql.push(as(sql, name));
    outerSql.push(quoteIdent(name));
    columns.push(column);
    if (!compares || !measures.has(name)) continue;

    const names = comparisonNames(name);
    selectSql.push(as(intent.growth ? `first_value(${sql}) OVER "earlier"` : previous(), names.previous));
    const [value, before] = [quoteIdent(name), quoteIdent(names.previous)];
    outerExpressions.set(names.change, `${value} - ${before}`);
    // abs(): with a negative start (a loss), "up" must still come out as a positive %.
    outerExpressions.set(names.changePct, `(${value} - ${before})::numeric / NULLIF(abs(${before}), 0) * 100`);
    outerSql.push(
      before,
      as(outerExpressions.get(names.change)!, names.change),
      as(outerExpressions.get(names.changePct)!, names.changePct)
    );
    const label = intent.growth
      ? growthLabel(intent.growth, growthBucket!.bucket!)
      : periodLabel(intent.comparePeriods!.previous.from, intent.comparePeriods!.previous.to);
    if (intent.comparePeriods) column.period = periodLabel(intent.comparePeriods.current.from, intent.comparePeriods.current.to);
    columns.push(
      { ...column, name: names.previous, role: "previous", period: label },
      { ...column, name: names.change, role: "change", period: undefined },
      { ...column, name: names.changePct, role: "change_pct", unit: "percent", period: undefined }
    );
  }

  // ---- HAVING ----
  const hasWindow = intent.calculations.some((c) => c.op === "percent_of_total");
  const wrap = compares || (hasWindow && intent.having.length > 0);
  // In a single SELECT, Postgres doesn't allow output aliases in HAVING, so repeat the
  // aggregate expression. With an outer step, the condition goes there: filtering
  // earlier would change the totals and the previous periods.
  const havingSql = intent.having.map((h) => {
    if (wrap) {
      const value = outerExpressions.get(h.field) ?? quoteIdent(h.field);
      outerWhere.push(`${value} ${COMPARISON_SQL[h.op]} ${param(h.value)}`);
      return "";
    }
    const item = intent.select.find((s) => s.aggregate && outputName(s) === h.field);
    const expression = item ? selectExpression(item) : calcExpression(intent.calculations.find((c) => c.alias === h.field)!);
    return `${expression} ${COMPARISON_SQL[h.op]} ${param(h.value)}`;
  }).filter(Boolean);

  // ---- ORDER BY ----
  const outputSet = new Set(columns.map((c) => c.name));
  const orderBySql = intent.orderBy.map((o) => {
    // An output name refers to the SELECT alias; otherwise (non-aggregated only,
    // enforced by the validator) it's a base-table column.
    const target = outputSet.has(o.field) ? quoteIdent(o.field) : col({ column: o.field });
    // NULLS LAST in both directions: Postgres puts NULLs *first* for DESC, which
    // would make "top 10 by revenue" start with rows that have no revenue.
    return `${target} ${o.direction === "desc" ? "DESC" : "ASC"} NULLS LAST`;
  });

  // ---- LIMIT (always present) ----
  const limit = Math.min(intent.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

  let lines = [`SELECT ${selectSql.join(", ")}`, `FROM ${tableSql(base)}`, ...joinSql];
  if (whereSql.length) lines.push(`WHERE ${whereSql.join(" AND ")}`);
  if (groupBySql.length) lines.push(`GROUP BY ${groupBySql.join(", ")}`);
  if (havingSql.length) lines.push(`HAVING ${havingSql.join(" AND ")}`);
  if (growthBucket) {
    // The row exactly one period (or year) earlier, within the same other groups.
    // RANGE with an interval compares dates, not row positions: if a month has no
    // rows, the next one gets "no previous value" instead of the wrong month.
    const others = intent.groupBy.filter((g) => g !== growthBucket).map((g) => dimension(g));
    lines.push(
      `WINDOW "earlier" AS (${others.length ? `PARTITION BY ${others.join(", ")} ` : ""}ORDER BY ${dimension(growthBucket)} ` +
        `RANGE BETWEEN interval ${growthInterval} PRECEDING AND interval ${growthInterval} PRECEDING)`
    );
  }
  if (wrap) {
    lines = [`SELECT ${outerSql.join(", ")}`, "FROM (", ...lines.map((l) => `  ${l}`), `) AS "result"`];
    if (outerWhere.length) lines.push(`WHERE ${outerWhere.join(" AND ")}`);
  }
  if (orderBySql.length) lines.push(`ORDER BY ${orderBySql.join(", ")}`);
  lines.push(`LIMIT ${param(limit)}`);

  const warnings = fanOutWarnings(intent, joins);
  if (intent.comparePeriods && Date.parse(intent.comparePeriods.current.to.replace(" ", "T")) > now.getTime()) {
    warnings.push(
      `${periodLabel(intent.comparePeriods.current.from, intent.comparePeriods.current.to)} isn't over yet, so its numbers are still incomplete compared with ${periodLabel(intent.comparePeriods.previous.from, intent.comparePeriods.previous.to)}.`
    );
  }

  return { text: lines.join("\n"), values, columns, joins, limit, warnings };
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
 * (Conditions in `related` compile to EXISTS, which never repeats rows.)
 */
function fanOutWarnings(intent: QueryIntent, joins: JoinStep[]): string[] {
  const operands = intent.calculations.flatMap((c) => [c.left, ...(c.right ? [c.right] : [])]);
  const sensitive = [...intent.select, ...intent.calculations, ...operands].some(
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
  for (const o of operands) {
    if (o.column && o.column !== "*") for (const t of pathTo(o.table ?? base)) groupedTables.add(t);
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
  let category: ColumnCategory;
  if (item.aggregate) category = aggregateCategory(item, base, schema);
  else if (item.bucket) category = "datetime";
  else category = schema.tables[sourceTable]?.columns.find((c) => c.name === item.column)?.category ?? "other";

  const out: OutputColumn = { name: outputName(item), category, sourceTable, sourceColumn: item.column };
  if (item.aggregate) out.aggregate = item.aggregate;
  if (item.bucket) out.bucket = item.bucket;
  return out;
}

function describeCalculation(calc: Calculation, intent: QueryIntent): OutputColumn {
  const out: OutputColumn = {
    name: calc.alias,
    category: "number",
    sourceTable: calculationTable(calc.left, intent) ?? (calc.right && calculationTable(calc.right, intent)) ?? intent.table,
    sourceColumn: calc.alias,
    calculated: true
  };
  const levels = fieldLevels(intent);
  if (levels.get(calc.alias) === "row") out.perRow = true;
  if (combinesRows(calc, levels)) out.aggregate = calc.aggregate;
  if (calc.op === "percent" || calc.op === "percent_of_total") out.unit = "percent";
  if (calc.op === "days_between") out.unit = "days";
  if (calc.op === "percent_of_total") out.role = "share";
  return out;
}

/** The table a calculation's numbers come from, followed through earlier steps. */
function calculationTable(o: Operand, intent: QueryIntent): string | undefined {
  if (o.column) return o.table ?? intent.table;
  if (!o.field) return undefined;
  const calc = intent.calculations.find((c) => c.alias === o.field);
  if (calc) return calculationTable(calc.left, intent) ?? (calc.right && calculationTable(calc.right, intent));
  return intent.select.find((s) => outputName(s) === o.field)?.table ?? intent.table;
}
