/*
 * Are two query results "the same answer"?
 *
 * Strict where it matters, lenient where it doesn't:
 *  - same number of rows, and every expected column must appear in the actual
 *    result with exactly the same values;
 *  - column NAMES and column ORDER don't matter ("revenue" vs "total_amount");
 *  - extra columns are fine (the AI often adds a readable name or an id);
 *  - numbers are compared at 2 decimals (avg() of the same data can differ in
 *    the 15th digit depending on the plan);
 *  - row order only matters when the case says `ordered` — and then only the
 *    order of the NUMBERS, so ties may come back in any order.
 */

type Row = Record<string, unknown>;

export interface CompareResult {
  match: boolean;
  reason?: string;
}

export function normalize(value: unknown): string {
  if (value === null || value === undefined) return "∅";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return JSON.stringify(value.map(normalize));
  // numeric strings ("12.50") compare as numbers
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)) return normalize(Number(value));
  return String(value).trim();
}

const isNumeric = (values: string[]) => values.every((v) => v === "∅" || /^-?\d+(\.\d+)?$/.test(v));

export function compareResults(expected: Row[], actual: Row[], options: { ordered?: boolean } = {}): CompareResult {
  if (expected.length !== actual.length) {
    return { match: false, reason: `expected ${expected.length} rows, got ${actual.length}` };
  }
  if (expected.length === 0) return { match: true };

  const expCols = columnsOf(expected);
  const actCols = columnsOf(actual);
  if (actCols.length < expCols.length) {
    return { match: false, reason: `expected ${expCols.length} columns, got ${actCols.length}` };
  }

  // Candidate actual columns for each expected column: same multiset of values.
  const candidates: number[][] = expCols.map((exp) => {
    const key = [...exp.values].sort().join("\u0000");
    return actCols.flatMap((act, i) => ([...act.values].sort().join("\u0000") === key ? [i] : []));
  });
  const missing = candidates.findIndex((c) => c.length === 0);
  if (missing >= 0) {
    return { match: false, reason: `no column has the values of "${expCols[missing].name}"` };
  }

  // Columns can match one by one but be paired up wrongly across rows, so try
  // assignments (tiny search: results have a handful of columns).
  const rowsMatch = (assignment: number[]): boolean => {
    const expRows = expected.map((_, r) => expCols.map((c) => c.values[r]));
    const actRows = actual.map((_, r) => assignment.map((i) => actCols[i].values[r]));
    const key = (row: string[]) => row.join("\u0000");
    const sortedExp = expRows.map(key).sort();
    const sortedAct = actRows.map(key).sort();
    if (sortedExp.some((k, i) => k !== sortedAct[i])) return false;
    if (!options.ordered) return true;
    // Order of the numbers must match; rows tied on them may swap.
    const numeric = expCols.map((c, i) => (isNumeric(c.values) ? i : -1)).filter((i) => i >= 0);
    const numbersOf = (rows: string[][]) => rows.map((row) => numeric.map((i) => row[i]).join("\u0000"));
    const e = numbersOf(expRows);
    const a = numbersOf(actRows);
    return e.every((k, i) => k === a[i]);
  };

  const search = (i: number, used: Set<number>, assignment: number[]): boolean => {
    if (i === expCols.length) return rowsMatch(assignment);
    for (const c of candidates[i]) {
      if (used.has(c)) continue;
      used.add(c);
      assignment.push(c);
      if (search(i + 1, used, assignment)) return true;
      assignment.pop();
      used.delete(c);
    }
    return false;
  };

  return search(0, new Set(), [])
    ? { match: true }
    : { match: false, reason: options.ordered ? "same values, but wrong pairing or order" : "same values, but paired up differently" };
}

function columnsOf(rows: Row[]): { name: string; values: string[] }[] {
  return Object.keys(rows[0]).map((name) => ({ name, values: rows.map((row) => normalize(row[name])) }));
}
