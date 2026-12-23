import type { DateBucket } from "./schema";

/*
 * Words for periods, shown next to the numbers in charts and tables ("Revenue (2023)").
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

/** [from, to) → "2023", "Q1 2023", "Mar 2023", or "5 Jan 2023 – 9 Feb 2023" (last day included). */
export function periodLabel(from: string, to: string): string {
  const start = new Date(from.slice(0, 10) + "T00:00:00Z");
  const end = new Date(to.slice(0, 10) + "T00:00:00Z");
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth();

  if (start.getUTCDate() === 1 && end.getUTCDate() === 1) {
    const months = (end.getUTCFullYear() - y) * 12 + end.getUTCMonth() - m;
    if (months === 12 && m === 0) return `${y}`;
    if (months === 3 && m % 3 === 0) return `Q${m / 3 + 1} ${y}`;
    if (months === 1) return `${MONTHS[m]} ${y}`;
    if (months > 1) {
      const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
      return `${MONTHS[m]} ${y} – ${MONTHS[last.getUTCMonth()]} ${last.getUTCFullYear()}`;
    }
  }
  const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  // `to` is exclusive when it is a plain date; show the last day that counts.
  const last = end > start ? new Date(end.getTime() - DAY_MS) : start;
  return last.getTime() === start.getTime() ? day(start) : `${day(start)} – ${day(last)}`;
}

/** What a growth query compares with. */
export function growthLabel(growth: "previous" | "year_ago", bucket: DateBucket): string {
  return growth === "year_ago" ? "a year earlier" : `previous ${bucket}`;
}

/** Interval back to the compared bucket (fixed table: goes into the SQL as a literal). */
export const PREVIOUS_INTERVAL: Record<DateBucket, string> = {
  day: "'1 day'",
  week: "'7 days'",
  month: "'1 month'",
  quarter: "'3 months'",
  year: "'1 year'"
};
