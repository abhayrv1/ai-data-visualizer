import type { ColumnCategory, ColumnInfo, DatabaseSchema } from "../database/schema-types";
import type { IntentIssue } from "./errors";
import { outputName, type QueryIntent } from "./schema";

/*
 * Phase 3, step 1: does the (already shape-valid) intent make sense for THIS database?
 *
 *  - The table and every column must exist in the introspected schema. This is the
 *    whitelist: only names Postgres itself told us about can reach the compiler.
 *  - Operations must fit column types: no SUM over text, no month bucket on a number,
 *    no "length > 'abc'".
 *  - Filter values must fit the column (numbers for number columns, a real enum value
 *    for enum columns...).
 *  - orderBy must point at something that exists in the output.
 *
 * Returns ALL issues (not just the first) so the LLM can fix everything in one retry.
 */

const AGGREGATE_ALLOWED: Record<string, ColumnCategory[]> = {
  count: ["number", "text", "datetime", "boolean", "other"],
  count_distinct: ["number", "text", "datetime", "boolean"],
  sum: ["number"],
  avg: ["number"],
  min: ["number", "text", "datetime"],
  max: ["number", "text", "datetime"]
};

const ORDERING_OPS = new Set(["gt", "gte", "lt", "lte"]);

/** ISO-8601 date or date-time, e.g. 2022-06-01, 2022-06-01T10:00, 2022-06-01 10:00:00Z */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;

export function validateIntent(intent: QueryIntent, schema: DatabaseSchema): IntentIssue[] {
  const issues: IntentIssue[] = [];

  // Object.hasOwn, not `schema.tables[name]`: a name like "constructor" or
  // "__proto__" must not resolve to something inherited from Object.prototype.
  if (!Object.hasOwn(schema.tables, intent.table)) {
    issues.push({
      path: ["table"],
      message: `Unknown table "${intent.table}".${suggest(intent.table, Object.keys(schema.tables))}`
    });
    return issues; // nothing else can be checked without the table
  }

  const table = schema.tables[intent.table];
  const columns = new Map(table.columns.map((c) => [c.name, c]));
  const hasAggregate = intent.select.some((s) => s.aggregate);

  const lookup = (name: string, path: (string | number)[]): ColumnInfo | undefined => {
    const col = columns.get(name);
    if (!col) {
      issues.push({
        path,
        message: `Column "${name}" does not exist in table "${table.name}".${suggest(name, [...columns.keys()])}`
      });
    }
    return col;
  };

  // ---- select ----
  intent.select.forEach((item, i) => {
    if (item.column === "*") return; // COUNT(*) — Zod already ensured that
    const col = lookup(item.column, ["select", i, "column"]);
    if (!col) return;

    if (item.bucket && col.category !== "datetime") {
      issues.push({
        path: ["select", i, "bucket"],
        message: `Cannot bucket "${col.name}" by ${item.bucket}: it is ${col.category} (${col.dataType}), not a date/time.`
      });
    }
    if (item.aggregate && !AGGREGATE_ALLOWED[item.aggregate].includes(col.category)) {
      issues.push({
        path: ["select", i, "aggregate"],
        message: `Cannot use ${item.aggregate} on "${col.name}" (${col.dataType}).`
      });
    }
  });

  // ---- groupBy ----
  intent.groupBy.forEach((g, i) => {
    const col = lookup(g.column, ["groupBy", i, "column"]);
    if (!col) return;
    if (g.bucket && col.category !== "datetime") {
      issues.push({
        path: ["groupBy", i, "bucket"],
        message: `Cannot bucket "${col.name}" by ${g.bucket}: it is not a date/time column.`
      });
    }
    if (col.category === "other") {
      issues.push({
        path: ["groupBy", i, "column"],
        message: `Cannot group by "${col.name}" (${col.dataType}).`
      });
    }
  });

  // ---- filters ----
  intent.filters.forEach((f, i) => {
    const col = lookup(f.column, ["filters", i, "column"]);
    if (!col) return;
    if (!("value" in f)) return; // is_null / is_not_null: valid for every type
    checkFilterValue(col, f.op, f.value, ["filters", i], issues);
  });

  // ---- orderBy ----
  const outputs = new Set(intent.select.map(outputName));
  intent.orderBy.forEach((o, i) => {
    if (outputs.has(o.field)) return;
    // Without aggregation, SQL may also sort by a table column that isn't selected.
    if (!hasAggregate && columns.has(o.field)) return;
    const options = hasAggregate ? [...outputs] : [...outputs, ...columns.keys()];
    issues.push({
      path: ["orderBy", i, "field"],
      message:
        `Cannot order by "${o.field}". ` +
        (hasAggregate
          ? `In an aggregated query, order by one of the output names: ${[...outputs].join(", ")}.`
          : `Use an output name or a column of "${table.name}".`) +
        suggest(o.field, options)
    });
  });

  return issues;
}

function checkFilterValue(
  col: ColumnInfo,
  op: string,
  value: string | number | boolean,
  path: (string | number)[],
  issues: IntentIssue[]
) {
  const bad = (message: string) => issues.push({ path: [...path, "value"], message });

  switch (col.category) {
    case "number":
      if (typeof value !== "number") bad(`"${col.name}" is a number column; value must be a number, got ${JSON.stringify(value)}.`);
      break;

    case "boolean":
      if (typeof value !== "boolean") bad(`"${col.name}" is a boolean column; value must be true or false.`);
      if (ORDERING_OPS.has(op)) issues.push({ path: [...path, "op"], message: `Use eq/neq on boolean column "${col.name}".` });
      break;

    case "datetime":
      if (typeof value !== "string" || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value.replace(" ", "T")))) {
        bad(`"${col.name}" is a date/time column; value must be an ISO date like "2022-06-01" or "2022-06-01T10:00:00Z".`);
      }
      break;

    case "text":
      if (typeof value !== "string") {
        bad(`"${col.name}" is a text column; value must be a string.`);
      } else if (col.enumValues && !col.enumValues.includes(value)) {
        bad(`"${value}" is not a valid value for "${col.name}". Allowed: ${col.enumValues.join(", ")}.`);
      }
      break;

    default:
      issues.push({
        path: [...path, "op"],
        message: `"${col.name}" (${col.dataType}) can only be filtered with is_null / is_not_null.`
      });
  }
}

/** " Did you mean "x"?" for close typos (helps the LLM self-correct), else "". */
function suggest(name: string, candidates: string[]): string {
  const lower = name.toLowerCase();
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const d = levenshtein(lower, c.toLowerCase());
    if (d < bestDistance) {
      bestDistance = d;
      best = c;
    }
  }
  const threshold = Math.max(2, Math.floor(name.length / 3));
  return best !== null && bestDistance <= threshold ? ` Did you mean "${best}"?` : "";
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = temp;
    }
  }
  return prev[b.length];
}
