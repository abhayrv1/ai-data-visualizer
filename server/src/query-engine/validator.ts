import type { ColumnCategory, ColumnInfo, DatabaseSchema } from "../database/schema-types";
import type { IntentIssue } from "./errors";
import { MAX_JOIN_HOPS, planJoins } from "./join-planner";
import { outputName, type Filter, type QueryIntent } from "./schema";

/*
 * Does the (already shape-valid) intent make sense for THIS database?
 *
 *  - Every table and column must exist in the introspected schema. This is the
 *    whitelist: only names Postgres itself told us about can reach the compiler.
 *  - Every referenced table must be reachable from the base table via foreign keys.
 *  - Operations must fit column types: no SUM over text, no month bucket on a number,
 *    no "length > 'abc'", no text search on a number.
 *  - Filter values must fit the column (numbers for number columns, real enum values...).
 *  - orderBy / having must point at something that exists in the output.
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
const isIsoDate = (v: unknown) =>
  typeof v === "string" && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v.replace(" ", "T")));

type Path = (string | number)[];

export function validateIntent(intent: QueryIntent, schema: DatabaseSchema): IntentIssue[] {
  const issues: IntentIssue[] = [];
  const tableNames = Object.keys(schema.tables);

  // Object.hasOwn, not `schema.tables[name]`: a name like "constructor" or
  // "__proto__" must not resolve to something inherited from Object.prototype.
  const tableExists = (name: string) => Object.hasOwn(schema.tables, name);

  if (!tableExists(intent.table)) {
    issues.push({
      path: ["table"],
      message: `Unknown table "${intent.table}".${suggest(intent.table, tableNames)}`
    });
    return issues; // nothing else can be checked without the base table
  }

  const base = intent.table;
  const hasAggregate = intent.select.some((s) => s.aggregate);
  const referencedTables = new Set<string>();

  /**
   * Resolve { table?, column } to the column's metadata, recording an issue if the
   * table or column doesn't exist. `table` omitted = base table.
   */
  const lookup = (ref: { table?: string; column: string }, path: Path): ColumnInfo | undefined => {
    const tableName = ref.table ?? base;
    if (!tableExists(tableName)) {
      issues.push({
        path: [...path, "table"],
        message: `Unknown table "${tableName}".${suggest(tableName, tableNames)}`
      });
      return undefined;
    }
    referencedTables.add(tableName);
    const table = schema.tables[tableName];
    const col = table.columns.find((c) => c.name === ref.column);
    if (!col) {
      const names = table.columns.map((c) => c.name);
      issues.push({
        path: [...path, "column"],
        message: `Column "${ref.column}" does not exist in table "${tableName}".${suggest(ref.column, names)}${otherTablesWith(ref.column, tableName, schema)}`
      });
    }
    return col;
  };

  // ---- select ----
  intent.select.forEach((item, i) => {
    if (item.column === "*") {
      // COUNT(*) counts rows of the whole (joined) result; a table on it is meaningless
      if (item.table && item.table !== base) {
        issues.push({ path: ["select", i, "table"], message: 'Use "table" only with a real column, not with "*".' });
      }
      return;
    }
    const col = lookup(item, ["select", i]);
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
    const col = lookup(g, ["groupBy", i]);
    if (!col) return;
    if (g.bucket && col.category !== "datetime") {
      issues.push({
        path: ["groupBy", i, "bucket"],
        message: `Cannot bucket "${col.name}" by ${g.bucket}: it is not a date/time column.`
      });
    }
    if (col.category === "other") {
      issues.push({ path: ["groupBy", i, "column"], message: `Cannot group by "${col.name}" (${col.dataType}).` });
    }
  });

  // ---- filters ----
  intent.filters.forEach((f, i) => {
    const col = lookup(f, ["filters", i]);
    if (col) checkFilter(col, f, ["filters", i], issues);
  });

  // ---- having ----
  intent.having.forEach((h, i) => {
    const item = intent.select.find((s) => s.aggregate && outputName(s) === h.field);
    if (!item) return; // Zod already reported it
    const isNumeric =
      item.aggregate === "count" || item.aggregate === "count_distinct" ||
      item.aggregate === "sum" || item.aggregate === "avg" ||
      lookupCategory(schema, item.table ?? base, item.column) === "number";
    if (isNumeric && typeof h.value !== "number") {
      issues.push({ path: ["having", i, "value"], message: `"${h.field}" is a number; value must be a number.` });
    } else if (!isNumeric && lookupCategory(schema, item.table ?? base, item.column) === "datetime" && !isIsoDate(h.value)) {
      issues.push({ path: ["having", i, "value"], message: `"${h.field}" is a date; value must be an ISO date like "2022-06-01".` });
    }
  });

  // ---- orderBy ----
  const outputs = new Set(intent.select.map(outputName));
  const baseColumns = new Set(schema.tables[base].columns.map((c) => c.name));
  intent.orderBy.forEach((o, i) => {
    if (outputs.has(o.field)) return;
    // Without aggregation, SQL may also sort by a base-table column that isn't selected.
    if (!hasAggregate && baseColumns.has(o.field)) return;
    const options = hasAggregate ? [...outputs] : [...outputs, ...baseColumns];
    issues.push({
      path: ["orderBy", i, "field"],
      message:
        `Cannot order by "${o.field}". ` +
        (hasAggregate
          ? `In an aggregated query, order by one of the output names: ${[...outputs].join(", ")}.`
          : `Use an output name or a column of "${base}". To sort by another table's column, select it.`) +
        suggest(o.field, options)
    });
  });

  // ---- joins: every referenced table must be reachable through foreign keys ----
  const joinResult = planJoins(schema, base, referencedTables);
  if (!joinResult.ok) {
    for (const table of joinResult.unreachable) {
      issues.push({
        path: ["table"],
        message:
          `Table "${table}" cannot be connected to "${base}" through foreign keys` +
          ` (within ${MAX_JOIN_HOPS} joins). Use a different base table or answer "unanswerable".`
      });
    }
  }

  return issues;
}

function lookupCategory(schema: DatabaseSchema, table: string, column: string): ColumnCategory | undefined {
  return schema.tables[table]?.columns.find((c) => c.name === column)?.category;
}

function checkFilter(col: ColumnInfo, f: Filter, path: Path, issues: IntentIssue[]) {
  const badOp = (message: string) => issues.push({ path: [...path, "op"], message });

  if (!("value" in f)) return; // is_null / is_not_null: valid for every type

  if (col.category === "other") {
    badOp(`"${col.name}" (${col.dataType}) can only be filtered with is_null / is_not_null.`);
    return;
  }

  // ---- text search ----
  if (f.op === "contains" || f.op === "starts_with" || f.op === "ends_with") {
    if (col.category !== "text" || col.enumValues) {
      badOp(
        col.enumValues
          ? `"${col.name}" has fixed values (${col.enumValues.join(", ")}); use eq or in instead of ${f.op}.`
          : `${f.op} only works on text columns; "${col.name}" is ${col.category}.`
      );
    }
    return;
  }

  // ---- between (numbers only) ----
  if (f.op === "between") {
    if (col.category === "datetime") {
      // BETWEEN '2022-06-01' AND '2022-06-30' on a timestamp silently drops everything
      // after midnight on June 30. gte start + lt day-after-end is always correct.
      badOp(`Use gte (start) and lt (day after the end) for date ranges on "${col.name}", not between.`);
    } else if (col.category !== "number") {
      badOp(`between only works on number columns; "${col.name}" is ${col.category}.`);
    }
    return;
  }

  // ---- in / not_in: check every element ----
  if (f.op === "in" || f.op === "not_in") {
    if (col.category === "boolean") {
      badOp(`Use eq/neq on boolean column "${col.name}".`);
      return;
    }
    f.value.forEach((v, j) => checkScalar(col, v, [...path, "value", j], issues));
    return;
  }

  // ---- comparisons ----
  if (col.category === "boolean" && ORDERING_OPS.has(f.op)) {
    badOp(`Use eq/neq on boolean column "${col.name}".`);
  }
  if (col.enumValues && ORDERING_OPS.has(f.op)) {
    badOp(`"${col.name}" has fixed values; use eq, neq or in.`);
  }
  checkScalar(col, f.value, [...path, "value"], issues);
}

function checkScalar(col: ColumnInfo, value: unknown, path: Path, issues: IntentIssue[]) {
  const bad = (message: string) => issues.push({ path, message });
  switch (col.category) {
    case "number":
      if (typeof value !== "number") bad(`"${col.name}" is a number column; value must be a number, got ${JSON.stringify(value)}.`);
      break;
    case "boolean":
      if (typeof value !== "boolean") bad(`"${col.name}" is a boolean column; value must be true or false.`);
      break;
    case "datetime":
      if (!isIsoDate(value)) bad(`"${col.name}" is a date/time column; value must be an ISO date like "2022-06-01" or "2022-06-01T10:00:00Z".`);
      break;
    case "text":
      if (typeof value !== "string") {
        bad(`"${col.name}" is a text column; value must be a string.`);
      } else if (col.enumValues && !col.enumValues.includes(value)) {
        bad(`"${value}" is not a valid value for "${col.name}". Allowed: ${col.enumValues.join(", ")}.`);
      }
      break;
  }
}

/**
 * " Column x exists in: a, b." — helps the LLM add the right `table`. Only tables
 * that can actually be joined to `exclude` are suggested (views have no foreign keys).
 */
function otherTablesWith(column: string, exclude: string, schema: DatabaseSchema): string {
  const tables = Object.values(schema.tables)
    .filter((t) => t.name !== exclude && t.columns.some((c) => c.name === column))
    .map((t) => t.name)
    .filter((name) => planJoins(schema, exclude, [name]).ok)
    .slice(0, 5);
  return tables.length ? ` Column "${column}" exists in: ${tables.join(", ")} (set "table").` : "";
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
