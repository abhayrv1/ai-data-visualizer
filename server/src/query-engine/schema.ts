import { z } from "zod";
import {
  comparesPeriods,
  comparisonNames,
  fieldLevels,
  isAggregated,
  measureNames,
  operandLevel,
  outputName
} from "./measures";

export { outputName };

/*
 * Query intent: the ONLY thing the LLM is allowed to produce.
 *
 * The LLM describes *what* it wants (table, columns, aggregates, filters...) as
 * JSON. It never writes SQL. This file checks the *shape* of that JSON.
 *
 * Two layers of validation, on purpose:
 *   1. Shape (this file): right keys, right types, allowed operators, internally
 *      consistent (e.g. GROUP BY matches the selected dimensions). Needs no database.
 *   2. Meaning (validator.ts): tables and columns exist in the introspected schema,
 *      a join path exists, and values fit the column types.
 *
 * Joins: the LLM never writes join conditions. It lists the tables to join, in
 * order ("joins": ["rental", "inventory", "film"]), and says which table a column
 * comes from ({ "table": "film", "column": "title" }). join-path.ts checks that each
 * listed table has a real foreign key to a table before it and builds the ON
 * condition from that key, so invented or wrong join conditions are impossible.
 *
 * Beyond plain columns and aggregates there are three building blocks:
 *   - calculations:   maths in small named steps (quantity × unit_price, a ÷ b, % of total)
 *   - related:        rows that have / don't have matching rows elsewhere ("never rented")
 *   - comparePeriods / growth: the same numbers for an earlier period, with the change
 */

// ---------- building blocks ----------

/**
 * Table / column names. Deliberately NOT restricted to [a-z_] here: real
 * databases have names like "Order Date". Safety comes from the validator, where
 * every name must exactly match a name from the introspected schema (whitelist) and
 * is then quoted. 63 = Postgres's maximum identifier length (NAMEDATALEN - 1).
 */
const Identifier = z.string().trim().min(1).max(63);

/**
 * Aliases are invented by the LLM, so they can't be whitelisted against the
 * schema. Instead we restrict them to a safe pattern (they are still quoted later).
 */
const Alias = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "alias must be letters, digits and _ only, not starting with a digit")
  .max(63);

export const AGGREGATES = ["count", "count_distinct", "sum", "avg", "min", "max"] as const;
export const Aggregate = z.enum(AGGREGATES);

/** Units for date_trunc(). Turning a timestamp into "the month it belongs to" etc. */
export const DATE_BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export const DateBucket = z.enum(DATE_BUCKETS);

export const COMPARISON_OPS = ["eq", "neq", "gt", "gte", "lt", "lte"] as const;
export const LIST_OPS = ["in", "not_in"] as const;
export const TEXT_OPS = ["contains", "starts_with", "ends_with"] as const;
export const NULL_OPS = ["is_null", "is_not_null"] as const;

/** Filter values are always sent to Postgres as $1, $2... parameters, never spliced into SQL. */
const Scalar = z.union([z.string().max(500), z.number(), z.boolean()]);

/**
 * Which table a column belongs to. Omitted = the intent's base `table`.
 * Any other table must be listed in `joins`.
 */
const TableRef = Identifier.optional();

// ---------- select ----------

/**
 * One output column. Either:
 *  - a dimension:   { column: "rating" }  or  { column: "payment_date", bucket: "month" }
 *                   or from another table: { table: "category", column: "name" }
 *  - an aggregate:  { column: "amount", aggregate: "sum" }  or  { column: "*", aggregate: "count" }
 */
export const SelectItem = z.strictObject({
  table: TableRef,
  column: z.union([z.literal("*"), Identifier]),
  aggregate: Aggregate.optional(),
  bucket: DateBucket.optional(),
  alias: Alias.optional()
});

// ---------- calculations ----------

export const CALC_OPS = ["add", "subtract", "multiply", "divide", "percent", "days_between", "percent_of_total"] as const;

/**
 * One side of a calculation, exactly one of:
 *   { column: "unit_price" }                      a column, per row
 *   { column: "amount", aggregate: "sum" }        an aggregate
 *   { field: "revenue" }                          an earlier calculation or an aggregate's alias
 *   { value: 1.2 }  or  { value: "2026-12-28" }    a number, or a date for days_between
 */
export const Operand = z
  .strictObject({
    table: TableRef,
    column: z.union([z.literal("*"), Identifier]).optional(),
    aggregate: Aggregate.optional(),
    field: Identifier.optional(),
    value: z.union([z.number(), z.string().max(40)]).optional()
  })
  .superRefine((o, ctx) => {
    const given = [o.column, o.field, o.value].filter((v) => v !== undefined).length;
    if (given !== 1) {
      ctx.addIssue({ code: "custom", message: 'give exactly one of "column", "field" or "value"' });
    } else if (o.column === undefined && (o.table || o.aggregate)) {
      ctx.addIssue({ code: "custom", message: '"table" and "aggregate" only go with "column"' });
    } else if (o.column === "*" && o.aggregate !== "count") {
      ctx.addIssue({ code: "custom", message: '"*" can only be used with aggregate "count"' });
    }
  });

/**
 * One step of maths. Steps are flat and named instead of nested formulas: easy for
 * the LLM to write, easy to check, and each step can build on earlier ones.
 *
 *   revenue             = sum(quantity × unit_price)
 *     { alias: "revenue", op: "multiply", left: {column: "quantity"}, right: {column: "unit_price"}, aggregate: "sum" }
 *   average order value = revenue ÷ number of orders
 *     { alias: "avg_order_value", op: "divide", left: {field: "revenue"}, right: {column: "order_id", aggregate: "count_distinct"} }
 */
export const Calculation = z.strictObject({
  alias: Alias,
  op: z.enum(CALC_OPS),
  left: Operand,
  right: Operand.optional(),
  /** Combine a per-row result over the group: sum(quantity × unit_price). */
  aggregate: z.enum(["sum", "avg", "min", "max"]).optional(),
  /** Intermediate step: usable by later calculations, not shown in the result. */
  hidden: z.boolean().optional()
});

// ---------- filters (WHERE, all ANDed) ----------

const ComparisonFilter = z.strictObject({
  table: TableRef,
  column: Identifier,
  op: z.enum(COMPARISON_OPS),
  value: Scalar
});

/** IS NULL / IS NOT NULL take no value; strictObject rejects one if the LLM adds it. */
const NullFilter = z.strictObject({
  table: TableRef,
  column: Identifier,
  op: z.enum(NULL_OPS)
});

/** IN / NOT IN a list. Compiled to `= ANY($n)`: one parameter for the whole list. */
const ListFilter = z.strictObject({
  table: TableRef,
  column: Identifier,
  op: z.enum(LIST_OPS),
  value: z.array(z.union([z.string().max(500), z.number()])).min(1).max(100)
});

/** Inclusive range for NUMBERS. For dates use gte + lt (see validator for why). */
const BetweenFilter = z.strictObject({
  table: TableRef,
  column: Identifier,
  op: z.literal("between"),
  value: z.tuple([z.number(), z.number()])
});

/**
 * Case-insensitive text search, compiled to ILIKE. The LLM gives plain text, not a
 * pattern: the compiler adds the % wildcards and escapes any % or _ in the text, so
 * "100%" searches for the characters "100%" instead of "100 followed by anything".
 */
const TextFilter = z.strictObject({
  table: TableRef,
  column: Identifier,
  op: z.enum(TEXT_OPS),
  value: z.string().min(1).max(200)
});

export const Filter = z.union([ComparisonFilter, NullFilter, ListFilter, BetweenFilter, TextFilter]);

// ---------- related rows (EXISTS / NOT EXISTS) ----------

export const MAX_JOINS_IN_PATH = 6;

/**
 * Keep rows that have at least one ("some") or no ("none") matching row elsewhere.
 *   customers who never rented:            { match: "none", joins: ["rental"] }
 *   ...who rented nothing in 2023:         + filters on rental.rental_date
 * `joins` is a path like the main one, starting from a table already in the query.
 * Unlike a normal join it never repeats rows, so counts stay right.
 */
export const RelatedCondition = z.strictObject({
  match: z.enum(["none", "some"]),
  joins: z.array(Identifier).min(1).max(MAX_JOINS_IN_PATH),
  /** ANDed, applied to the related rows. `table` omitted = the last table in `joins`. */
  filters: z.array(Filter).max(10).default([])
});

// ---------- period comparisons ----------

/** From (inclusive) to (exclusive), like the date filters. */
const Period = z.strictObject({ from: z.string().max(40), to: z.string().max(40) });

/** The same measures for two date ranges: value, previous value, change and change in %. */
export const ComparePeriods = z.strictObject({
  table: TableRef,
  column: Identifier,
  current: Period,
  previous: Period
});

/** For a query grouped by a date bucket: compare each bucket with an earlier one. */
export const GROWTH_BASES = ["previous", "year_ago"] as const;

// ---------- group by / having / order by ----------

export const GroupByItem = z.strictObject({
  table: TableRef,
  column: Identifier,
  bucket: DateBucket.optional()
});

/**
 * HAVING: filter groups by an aggregated value, e.g. "customers who spent more than
 * $150". `field` must be the output name of an aggregate select item.
 */
export const HavingItem = z.strictObject({
  field: Identifier,
  op: z.enum(COMPARISON_OPS),
  value: z.union([z.number(), z.string().max(100)])
});

/** `field` names an output column: a select alias, or a base-table column name. */
export const OrderByItem = z.strictObject({
  field: Identifier,
  direction: z.enum(["asc", "desc"]).default("asc")
});

// ---------- the intent ----------

export const MAX_LIMIT = 1000;
/** Most joins one query may have (keeps queries readable and fast). */
export const MAX_JOINS = MAX_JOINS_IN_PATH;

const IntentShape = z.strictObject({
  table: Identifier,
  /** Tables to join, in order; each needs a foreign key to the base table or an earlier entry. */
  joins: z.array(Identifier).max(MAX_JOINS).default([]),
  /** May be empty when `calculations` provides the output. */
  select: z.array(SelectItem).max(20).default([]),
  calculations: z.array(Calculation).max(10).default([]),
  filters: z.array(Filter).max(20).default([]),
  related: z.array(RelatedCondition).max(4).default([]),
  comparePeriods: ComparePeriods.optional(),
  growth: z.enum(GROWTH_BASES).optional(),
  groupBy: z.array(GroupByItem).max(10).default([]),
  having: z.array(HavingItem).max(10).default([]),
  orderBy: z.array(OrderByItem).max(5).default([]),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional()
});

/** Top-level keys in schema order (the order Gemini writes them in, see ai/prompt.ts). */
export const INTENT_KEYS = Object.keys(IntentShape.shape) as (keyof z.input<typeof IntentShape>)[];

export const QueryIntent = IntentShape.superRefine((intent, ctx) => {
  const hasAggregate = isAggregated(intent);
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });

  if (intent.select.length === 0 && !intent.calculations.some((c) => !c.hidden)) {
    issue(["select"], "select at least one column, aggregate or visible calculation");
  }
  // A column ref without `table` means the base table; normalize before comparing.
  const tableOf = (ref: { table?: string }) => ref.table ?? intent.table;

  intent.select.forEach((item, i) => {
    const path = ["select", i];

    // "*" only makes sense as COUNT(*)
    if (item.column === "*" && item.aggregate !== "count") {
      ctx.addIssue({
        code: "custom",
        path: [...path, "column"],
        message: '"*" can only be used with aggregate "count"'
      });
    }

    // date_trunc(sum(x)) is meaningless; buckets belong on dimensions
    if (item.bucket && item.aggregate) {
      ctx.addIssue({
        code: "custom",
        path: [...path, "bucket"],
        message: "bucket can only be used on a non-aggregated column"
      });
    }

    // SQL rule: with aggregates, every plain column must be in GROUP BY
    if (hasAggregate && !item.aggregate) {
      const grouped = intent.groupBy.some(
        (g) => tableOf(g) === tableOf(item) && g.column === item.column && g.bucket === item.bucket
      );
      if (!grouped) {
        const ref = item.table ? `${item.table}.${item.column}` : item.column;
        const desc = item.bucket ? `${ref} (bucket: ${item.bucket})` : ref;
        ctx.addIssue({
          code: "custom",
          path,
          message: `"${desc}" is not aggregated, so it must also appear in groupBy with the same table and bucket`
        });
      }
    }
  });

  checkCalculations(intent, hasAggregate, issue);
  checkPeriodComparison(intent, issue);

  // Output names must be unique, or the result rows would silently overwrite keys
  const seen = new Set<string>();
  const claim = (name: string, path: (string | number)[]) => {
    if (seen.has(name)) issue(path, `duplicate output name "${name}"; give one of them a different alias`);
    seen.add(name);
  };
  intent.select.forEach((item, i) => claim(outputName(item), ["select", i]));
  intent.calculations.forEach((c, i) => claim(c.alias, ["calculations", i, "alias"]));
  const measures = measureNames(intent);
  if (comparesPeriods(intent)) {
    for (const m of measures) {
      for (const name of Object.values(comparisonNames(m))) {
        claim(name, ["select"]);
        // Postgres would cut a longer name off, and the result key would not match.
        if (name.length > 63) issue(["select"], `"${m}" is too long to compare periods; give it a shorter alias`);
      }
    }
  }

  // HAVING filters aggregated groups, so it needs an aggregated query
  if (intent.having.length > 0) {
    const allowed = comparesPeriods(intent)
      ? measures.flatMap((m) => [m, ...Object.values(comparisonNames(m))])
      : measures;
    intent.having.forEach((h, i) => {
      if (!allowed.includes(h.field)) {
        issue(
          ["having", i, "field"],
          allowed.length === 0
            ? "having needs at least one aggregate in select"
            : `having.field must be the output name of an aggregate: ${allowed.join(", ")}`
        );
      }
    });
  }

  // Every table a column comes from must be the base table or listed in joins
  const available = new Set([intent.table, ...intent.joins]);
  const refs: [string, number, { table?: string; column: string }][] = [
    ...intent.select.map((r, i) => ["select", i, r] as [string, number, typeof r]),
    ...intent.filters.map((r, i) => ["filters", i, r] as [string, number, typeof r]),
    ...intent.groupBy.map((r, i) => ["groupBy", i, r] as [string, number, typeof r]),
    ...intent.calculations.flatMap((c, i) =>
      [c.left, c.right].flatMap((o) =>
        o?.column ? [["calculations", i, { table: o.table, column: o.column }] as [string, number, { table?: string; column: string }]] : []
      )
    )
  ];
  for (const [section, i, ref] of refs) {
    if (ref.table && !available.has(ref.table)) {
      ctx.addIssue({
        code: "custom",
        path: [section, i, "table"],
        message: `table "${ref.table}" is used but not joined; add it to "joins" (with any tables needed to connect it, in order)`
      });
    }
  }
  if (intent.comparePeriods?.table && !available.has(intent.comparePeriods.table)) {
    issue(["comparePeriods", "table"], `table "${intent.comparePeriods.table}" is used but not joined; add it to "joins"`);
  }
  // Conditions on related rows see only their own path
  intent.related.forEach((r, i) =>
    r.filters.forEach((f, j) => {
      if (f.table && !r.joins.includes(f.table)) {
        issue(["related", i, "filters", j, "table"], `table "${f.table}" is not in this condition's joins (${r.joins.join(", ")})`);
      }
    })
  );
  if (intent.joins.includes(intent.table)) {
    ctx.addIssue({ code: "custom", path: ["joins"], message: `"${intent.table}" is the base table; don't list it in joins` });
  }

  // BETWEEN [low, high] with low > high matches nothing; almost certainly a mistake
  const checkBetween = (f: z.output<typeof Filter>, path: (string | number)[]) => {
    if (f.op === "between" && f.value[0] > f.value[1]) issue([...path, "value"], "between needs [low, high] with low <= high");
  };
  intent.filters.forEach((f, i) => checkBetween(f, ["filters", i]));
  intent.related.forEach((r, i) => r.filters.forEach((f, j) => checkBetween(f, ["related", i, "filters", j])));
});

type Issue = (path: (string | number)[], message: string) => void;

/** Each calculation needs the right operands, all at the same level (per row or per group). */
function checkCalculations(intent: QueryIntent, hasAggregate: boolean, issue: Issue) {
  intent.calculations.forEach((calc, i) => {
    const path = ["calculations", i];
    const known = fieldLevels(intent, i);

    if (calc.op === "percent_of_total") {
      if (calc.right || calc.aggregate) issue(path, 'percent_of_total takes only "left"');
    } else if (!calc.right) {
      issue([...path, "right"], `${calc.op} needs "right"`);
      return;
    }

    const operands = [["left", calc.left] as const, ["right", calc.right] as const].filter(([, o]) => o !== undefined);
    const levels = operands.map(([side, o]) => {
      const level = operandLevel(o!, known);
      if (level === undefined) {
        const options = [...known.keys()];
        issue(
          [...path, side, "field"],
          `"${o!.field}" is not an aggregate's alias or an EARLIER calculation` +
            (options.length ? ` (available: ${options.join(", ")})` : "") +
            `; for a table column use "column"`
        );
      } else if (level === "window") {
        issue([...path, side], "a percent_of_total can't be used in another calculation");
      }
      return level;
    });
    if (levels.includes(undefined) || levels.includes("window")) return;

    const row = levels.includes("row");
    const group = levels.includes("group");
    if (!row && !group) issue(path, "a calculation needs at least one column or field, not only numbers");
    if (row && group) {
      issue(path, 'mixes a per-row column with an aggregate; add "aggregate" to the plain column too');
      return;
    }
    if (calc.op === "percent_of_total" && row) {
      issue([...path, "left"], "percent_of_total needs an aggregate: a column with \"aggregate\" or the alias of one");
    }
    if (["subtract", "divide", "percent", "days_between"].includes(calc.op) && JSON.stringify(calc.left) === JSON.stringify(calc.right)) {
      issue(path, `compares a value with itself, so the result is always the same. For the time until today use today's date as {"value": "YYYY-MM-DD"}`);
    }
    if (calc.op === "multiply" && operands.every(([, o]) => isSum(o!, intent))) {
      // Looks plausible, but is far too high: (2 + 3) × (10 + 20) is not 2 × 10 + 3 × 20.
      issue(
        path,
        "multiplies two totals, which is not the total of the products. Multiply the columns per row and sum the result: " +
          'left {"column": ...}, right {"column": ...} without aggregates, and "aggregate": "sum" on the calculation'
      );
    }
    // "aggregate" on operands that are already aggregated is harmless (one value per
    // group stays that value), so the compiler ignores it instead of failing here.
    if (row && !calc.aggregate && !calc.hidden && hasAggregate) {
      issue(path, `"${calc.alias}" is calculated per row in an aggregated query; add "aggregate" (e.g. sum) or "hidden": true`);
    }
  });
}

/** Is this operand a sum over the group, directly or through a field? */
function isSum(o: Operand, intent: QueryIntent): boolean {
  if (o.aggregate) return o.aggregate === "sum";
  if (o.field === undefined) return false;
  const calc = intent.calculations.find((c) => c.alias === o.field);
  return calc ? calc.aggregate === "sum" : intent.select.some((s) => s.aggregate === "sum" && outputName(s) === o.field);
}

function checkPeriodComparison(intent: QueryIntent, issue: Issue) {
  if (!comparesPeriods(intent)) return;
  if (intent.comparePeriods && intent.growth) {
    issue(["growth"], "use either comparePeriods or growth, not both");
    return;
  }
  const key = intent.growth ? "growth" : "comparePeriods";
  if (measureNames(intent).length === 0) issue([key], `${key} needs at least one aggregate to compare`);
  if (intent.calculations.some((c) => c.op === "percent_of_total")) {
    issue([key], `percent_of_total can't be combined with ${key}`);
  }

  const tableOf = (ref: { table?: string }) => ref.table ?? intent.table;

  if (intent.growth) {
    const buckets = intent.groupBy.filter((g) => g.bucket);
    if (buckets.length !== 1) {
      issue(["growth"], "growth needs exactly one groupBy with a date bucket (the periods to compare)");
      return;
    }
    const [bucket] = buckets;
    if (!intent.select.some((s) => !s.aggregate && tableOf(s) === tableOf(bucket) && s.column === bucket.column && s.bucket === bucket.bucket)) {
      issue(["select"], "growth needs the grouped date bucket in select");
    }
    if (intent.growth === "year_ago" && bucket.bucket === "week") {
      issue(["growth"], "weeks don't line up with the year before; use month or quarter with year_ago");
    }
    return;
  }

  const { comparePeriods } = intent;
  const sameColumn = (ref: { table?: string; column: string }) =>
    tableOf(ref) === tableOf(comparePeriods!) && ref.column === comparePeriods!.column;
  intent.filters.forEach((f, i) => {
    // A leftover date filter would silently cut one of the two periods.
    if (sameColumn(f)) issue(["filters", i], "comparePeriods already sets the dates; remove this filter");
  });
  intent.groupBy.forEach((g, i) => {
    if (sameColumn(g)) {
      issue(["groupBy", i], 'comparePeriods already returns both periods side by side: remove this groupBy. (Only for a trend over many months use "growth" instead of comparePeriods, with the date filtered to the later period.)');
    }
  });
}

/** Input type: what the LLM may send (defaults not yet applied). */
export type QueryIntentInput = z.input<typeof QueryIntent>;
/** Output type: after parsing (filters/groupBy/having/orderBy always arrays, direction always set). */
export type QueryIntent = z.output<typeof QueryIntent>;
export type SelectItem = z.infer<typeof SelectItem>;
export type Filter = z.infer<typeof Filter>;
export type HavingItem = z.infer<typeof HavingItem>;
export type Operand = z.infer<typeof Operand>;
export type Calculation = z.infer<typeof Calculation>;
export type RelatedCondition = z.output<typeof RelatedCondition>;
export type DateBucket = z.infer<typeof DateBucket>;
