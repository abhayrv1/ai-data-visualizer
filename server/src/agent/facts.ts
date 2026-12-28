import type { OutputColumn } from "../query-engine/compiler";
import type { AnalysisStep } from "./state";

/*
 * What the AI gets to see of a query result.
 *
 * Not the raw rows of a big table: that costs tokens, and language models are bad at
 * adding up long lists. Code computes the summary (total, highest, lowest, first and
 * last), and the AI only has to describe it.
 */

const MAX_ROWS_SHOWN = 24;

const round = (n: number) => Math.round(n * 100) / 100;

function show(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "number") return String(round(value));
  if (value instanceof Date) return value.toISOString().slice(0, 16);
  return String(value).slice(0, 80);
}

const isMeasure = (c: OutputColumn) =>
  c.category === "number" && !/(^|_)id$/i.test(c.name) && Boolean(c.aggregate || c.calculated);

/** Totals, extremes and first → last for each number, computed here, not by the AI. */
export function summaryLines(columns: OutputColumn[], rows: Record<string, unknown>[], overlapping: boolean): string[] {
  if (rows.length < 3) return [];
  const labels = columns.filter((c) => !isMeasure(c));
  const label = (row: Record<string, unknown>) => labels.map((c) => show(row[c.name])).join(" ");
  const time = columns.find((c) => c.category === "datetime" && c.bucket);

  return columns.filter(isMeasure).flatMap((c) => {
    const filled = rows.filter((r) => typeof r[c.name] === "number");
    if (filled.length < 3) return [];
    const value = (r: Record<string, unknown>) => r[c.name] as number;
    const high = filled.reduce((a, b) => (value(b) > value(a) ? b : a));
    const low = filled.reduce((a, b) => (value(b) < value(a) ? b : a));
    const parts = [`highest ${show(value(high))} (${label(high)})`, `lowest ${show(value(low))} (${label(low)})`];

    // Averages and percentages don't add up, and neither do overlapping groups.
    const adds = (c.aggregate === "sum" || c.aggregate === "count") && !c.unit && c.role !== "change" && !overlapping;
    if (adds) {
      const total = filled.reduce((sum, r) => sum + value(r), 0);
      parts.push(`total ${show(total)}`);
      // So "most of" can be judged: 43% is the largest group, but not most.
      if (total > 0 && !time) parts.push(`the highest is ${show((value(high) / total) * 100)}% of the total`);
    }

    if (time && labels.length === 1 && !c.role) {
      const ordered = [...filled].sort((a, b) => String(a[time.name]).localeCompare(String(b[time.name])));
      const [first, last] = [value(ordered[0]), value(ordered[ordered.length - 1])];
      parts.push(`first ${show(first)}, last ${show(last)}`);
      if (first !== 0) parts.push(`change from first to last ${show(((last - first) / Math.abs(first)) * 100)}%`);
    }
    return [`${c.name}: ${parts.join("; ")}`];
  });
}

/** One step as text for the prompt. */
export function stepToText(step: AnalysisStep, number: number): string {
  const head = `Step ${number}: ${step.question}`;
  if (!step.ok) return `${head}\nCould not be answered: ${step.reason}`;

  const { columns, rows, rowCount, warnings, limitReached } = step.result;
  if (rows.length === 0) return `${head}\nNo rows matched.`;

  const header = columns.map((c) => c.name + (c.period ? ` [${c.period}]` : "") + (c.unit === "percent" ? " [%]" : ""));
  const lines = rows.slice(0, MAX_ROWS_SHOWN).map((r) => columns.map((c) => show(r[c.name])).join(" | "));
  const summary = summaryLines(columns, rows, warnings.length > 0);
  return [
    head,
    header.join(" | "),
    ...lines,
    rowCount > MAX_ROWS_SHOWN ? `(first ${MAX_ROWS_SHOWN} of ${rowCount} rows${limitReached ? ", result cut off" : ""})` : `(${rowCount} rows)`,
    ...summary.map((s) => `Summary of ${s}`),
    ...warnings.map((w) => `Note: ${w}`)
  ].join("\n");
}
