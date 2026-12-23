import type { Calculation, Operand, QueryIntent, SelectItem } from "./schema";

/*
 * Small questions about an intent that the schema, the validator and the compiler
 * all need to answer the same way: what is each output called, is the query
 * aggregated, and at which level does a calculation work?
 *
 * (Type-only import from schema.ts: no runtime cycle.)
 */

type IntentParts = Pick<QueryIntent, "select" | "calculations" | "comparePeriods" | "growth">;

/**
 * Where a value lives:
 *  - "row":    one value per table row       (quantity × unit_price)
 *  - "group":  one value per group / result   (sum(amount), revenue ÷ orders)
 *  - "window": needs all groups at once       (percent of total)
 * Mixing "row" and "group" in one calculation is an error, as in SQL.
 */
export type Level = "row" | "group" | "window";

/**
 * The name a select item will have in the result set. Used to detect duplicate
 * output names and to resolve orderBy/having fields. The compiler uses the same rule.
 *   { column: "amount", aggregate: "sum" }           -> "sum_amount"
 *   { column: "*", aggregate: "count" }               -> "count"
 *   { column: "payment_date", bucket: "month" }       -> "payment_date_month"
 *   { table: "category", column: "name" }             -> "name"  (give an alias!)
 */
export function outputName(item: SelectItem): string {
  if (item.alias) return item.alias;
  if (item.aggregate) {
    return item.column === "*" ? item.aggregate : `${item.aggregate}_${item.column}`;
  }
  return item.bucket ? `${item.column}_${item.bucket}` : item.column;
}

/** Names of the extra columns a period comparison adds to each measure. */
export const comparisonNames = (measure: string) => ({
  previous: `${measure}_previous`,
  change: `${measure}_change`,
  changePct: `${measure}_change_pct`
});

/** Level of an operand; "any" for plain numbers, undefined if `field` is unknown. */
export function operandLevel(operand: Operand, known: Map<string, Level>): Level | "any" | undefined {
  if (operand.value !== undefined) return "any";
  if (operand.field !== undefined) return known.get(operand.field);
  return operand.aggregate ? "group" : "row";
}

/** Does the calculation combine per-row values itself (sum(quantity × unit_price))? */
export function combinesRows(calc: Calculation, known: Map<string, Level>): boolean {
  return Boolean(calc.aggregate) && [calc.left, calc.right].some((o) => o && operandLevel(o, known) === "row");
}

/** Level of the finished calculation. Assumes its operands are consistent (Zod checks that). */
function calculationLevel(calc: Calculation, known: Map<string, Level>): Level {
  if (calc.op === "percent_of_total") return "window";
  if (calc.aggregate) return "group";
  const levels = [calc.left, calc.right].map((o) => (o ? operandLevel(o, known) : "any"));
  return levels.includes("row") ? "row" : "group";
}

/**
 * Level of everything a calculation may refer to with `field`: aggregated select
 * items and calculations. `before` = only calculations listed before this index
 * (a calculation can only build on earlier ones, so there are no cycles).
 */
export function fieldLevels(intent: Pick<IntentParts, "select" | "calculations">, before = Infinity): Map<string, Level> {
  const known = new Map<string, Level>();
  for (const s of intent.select) if (s.aggregate) known.set(outputName(s), "group");
  intent.calculations.forEach((c, i) => {
    if (i < before) known.set(c.alias, calculationLevel(c, known));
  });
  return known;
}

/** Does the query combine rows (aggregates anywhere)? Then plain columns must be grouped. */
export function isAggregated(intent: Pick<IntentParts, "select" | "calculations">): boolean {
  if (intent.select.some((s) => s.aggregate)) return true;
  return [...fieldLevels(intent).values()].some((level) => level !== "row");
}

/** Visible numbers per group: what `having` can filter and period comparisons compare. */
export function measureNames(intent: Pick<IntentParts, "select" | "calculations">): string[] {
  const levels = fieldLevels(intent);
  return [
    ...intent.select.filter((s) => s.aggregate).map(outputName),
    ...intent.calculations.filter((c) => !c.hidden && levels.get(c.alias) !== "row").map((c) => c.alias)
  ];
}

export const comparesPeriods = (intent: Pick<IntentParts, "comparePeriods" | "growth">): boolean =>
  Boolean(intent.comparePeriods || intent.growth);

/** Every column name in the result, in order. */
export function outputNames(intent: IntentParts): string[] {
  const measures = new Set(measureNames(intent));
  const names = [...intent.select.map(outputName), ...intent.calculations.filter((c) => !c.hidden).map((c) => c.alias)];
  if (!comparesPeriods(intent)) return names;
  return names.flatMap((n) => (measures.has(n) ? [n, ...Object.values(comparisonNames(n))] : [n]));
}
