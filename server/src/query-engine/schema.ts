import { z } from "zod";

/*
 * Query intent: the ONLY thing the LLM is allowed to produce.
 *
 * The LLM describes *what* it wants (table, columns, aggregates, filters...) as
 * JSON. It never writes SQL. This file checks the *shape* of that JSON.
 *
 * Two layers of validation, on purpose:
 *   1. Shape (this file, Phase 2): right keys, right types, allowed operators,
 *      internally consistent (e.g. GROUP BY matches the selected dimensions).
 *      Needs no database.
 *   2. Meaning (validator, Phase 3): the table and columns actually exist in the
 *      introspected schema, and filter values fit the column types.
 *
 * Phase 2 scope: one table, no joins, no HAVING, filters are ANDed.
 */

// ---------- building blocks ----------

/**
 * Table / column names. Deliberately NOT restricted to [a-z_] here: real
 * databases have names like "Order Date". Safety comes from Phase 3, where every
 * name must exactly match a name from the introspected schema (whitelist) and is
 * then quoted. 63 = Postgres's maximum identifier length (NAMEDATALEN - 1).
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

/** Filter values are always sent to Postgres as $1, $2... parameters, never spliced into SQL. */
const FilterValue = z.union([z.string().max(500), z.number(), z.boolean()]);

// ---------- select ----------

/**
 * One output column. Either:
 *  - a dimension:   { column: "rating" }  or  { column: "payment_date", bucket: "month" }
 *  - an aggregate:  { column: "amount", aggregate: "sum" }  or  { column: "*", aggregate: "count" }
 */
export const SelectItem = z.strictObject({
  column: z.union([z.literal("*"), Identifier]),
  aggregate: Aggregate.optional(),
  bucket: DateBucket.optional(),
  alias: Alias.optional()
});

// ---------- filters (WHERE, all ANDed) ----------

const ComparisonFilter = z.strictObject({
  column: Identifier,
  op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]),
  value: FilterValue
});

/** IS NULL / IS NOT NULL take no value; strictObject rejects one if the LLM adds it. */
const NullFilter = z.strictObject({
  column: Identifier,
  op: z.enum(["is_null", "is_not_null"])
});

export const Filter = z.union([ComparisonFilter, NullFilter]);

// ---------- group by / order by ----------

export const GroupByItem = z.strictObject({
  column: Identifier,
  bucket: DateBucket.optional()
});

/** `field` names an output column: a select alias, or a column name. */
export const OrderByItem = z.strictObject({
  field: Identifier,
  direction: z.enum(["asc", "desc"]).default("asc")
});

// ---------- the intent ----------

export const MAX_LIMIT = 1000;

const IntentShape = z.strictObject({
  table: Identifier,
  select: z.array(SelectItem).min(1).max(20),
  filters: z.array(Filter).max(20).default([]),
  groupBy: z.array(GroupByItem).max(10).default([]),
  orderBy: z.array(OrderByItem).max(5).default([]),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional()
});

/**
 * The name a select item will have in the result set. Used to detect duplicate
 * output names and to resolve orderBy fields. The compiler must use the same rule.
 *   { column: "amount", aggregate: "sum" }           -> "sum_amount"
 *   { column: "*", aggregate: "count" }               -> "count"
 *   { column: "payment_date", bucket: "month" }       -> "payment_date_month"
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
        (g) => g.column === item.column && g.bucket === item.bucket
      );
      if (!grouped) {
        const desc = item.bucket ? `${item.column} (bucket: ${item.bucket})` : item.column;
        ctx.addIssue({
          code: "custom",
          path,
          message: `"${desc}" is not aggregated, so it must also appear in groupBy with the same bucket`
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
});

/** Input type: what the LLM may send (defaults not yet applied). */
export type QueryIntentInput = z.input<typeof QueryIntent>;
/** Output type: after parsing (filters/groupBy/orderBy always arrays, direction always set). */
export type QueryIntent = z.output<typeof QueryIntent>;
export type SelectItem = z.infer<typeof SelectItem>;
export type Filter = z.infer<typeof Filter>;
