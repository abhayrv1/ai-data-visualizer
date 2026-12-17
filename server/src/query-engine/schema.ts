import { z } from "zod";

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
export const MAX_JOINS = 6;

const IntentShape = z.strictObject({
  table: Identifier,
  /** Tables to join, in order; each needs a foreign key to the base table or an earlier entry. */
  joins: z.array(Identifier).max(MAX_JOINS).default([]),
  select: z.array(SelectItem).min(1).max(20),
  filters: z.array(Filter).max(20).default([]),
  groupBy: z.array(GroupByItem).max(10).default([]),
  having: z.array(HavingItem).max(10).default([]),
  orderBy: z.array(OrderByItem).max(5).default([]),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional()
});

/**
 * The name a select item will have in the result set. Used to detect duplicate
 * output names and to resolve orderBy/having fields. The compiler uses the same rule.
 *   { column: "amount", aggregate: "sum" }           -> "sum_amount"
 *   { column: "*", aggregate: "count" }               -> "count"
 *   { column: "payment_date", bucket: "month" }       -> "payment_date_month"
 *   { table: "category", column: "name" }             -> "name"  (give an alias!)
 */
export function outputName(item: z.infer<typeof SelectItem>): string {
  if (item.alias) return item.alias;
  if (item.aggregate) {
    return item.column === "*" ? item.aggregate : `${item.aggregate}_${item.column}`;
  }
  return item.bucket ? `${item.column}_${item.bucket}` : item.column;
}

export const QueryIntent = IntentShape.superRefine((intent, ctx) => {
  const hasAggregate = intent.select.some((s) => s.aggregate);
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

  // Output names must be unique, or the result rows would silently overwrite keys
  const seen = new Map<string, number>();
  intent.select.forEach((item, i) => {
    const name = outputName(item);
    if (seen.has(name)) {
      ctx.addIssue({
        code: "custom",
        path: ["select", i],
        message: `duplicate output name "${name}"; give one of them a different alias`
      });
    }
    seen.set(name, i);
  });

  // HAVING filters aggregated groups, so it needs an aggregated query
  if (intent.having.length > 0) {
    const aggregateOutputs = new Set(intent.select.filter((s) => s.aggregate).map(outputName));
    intent.having.forEach((h, i) => {
      if (!aggregateOutputs.has(h.field)) {
        ctx.addIssue({
          code: "custom",
          path: ["having", i, "field"],
          message:
            aggregateOutputs.size === 0
              ? "having needs at least one aggregate in select"
              : `having.field must be the output name of an aggregate: ${[...aggregateOutputs].join(", ")}`
        });
      }
    });
  }

  // Every table a column comes from must be the base table or listed in joins
  const available = new Set([intent.table, ...intent.joins]);
  const refs: [string, number, { table?: string; column: string }][] = [
    ...intent.select.map((r, i) => ["select", i, r] as [string, number, typeof r]),
    ...intent.filters.map((r, i) => ["filters", i, r] as [string, number, typeof r]),
    ...intent.groupBy.map((r, i) => ["groupBy", i, r] as [string, number, typeof r])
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
  if (intent.joins.includes(intent.table)) {
    ctx.addIssue({ code: "custom", path: ["joins"], message: `"${intent.table}" is the base table; don't list it in joins` });
  }

  // BETWEEN [low, high] with low > high matches nothing; almost certainly a mistake
  intent.filters.forEach((f, i) => {
    if (f.op === "between" && f.value[0] > f.value[1]) {
      ctx.addIssue({
        code: "custom",
        path: ["filters", i, "value"],
        message: "between needs [low, high] with low <= high"
      });
    }
  });
});

/** Input type: what the LLM may send (defaults not yet applied). */
export type QueryIntentInput = z.input<typeof QueryIntent>;
/** Output type: after parsing (filters/groupBy/having/orderBy always arrays, direction always set). */
export type QueryIntent = z.output<typeof QueryIntent>;
export type SelectItem = z.infer<typeof SelectItem>;
export type Filter = z.infer<typeof Filter>;
export type HavingItem = z.infer<typeof HavingItem>;
