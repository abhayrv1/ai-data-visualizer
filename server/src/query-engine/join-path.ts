import type { DatabaseSchema, Relationship } from "../database/schema-types";

/*
 * Join path checking: the AI lists the tables to join, in order; we CHECK that
 * every step follows a real foreign key. No searching.
 *
 *   { "table": "payment", "joins": ["rental", "inventory", "film", "film_category", "category"] }
 *
 * Rule: each table in `joins` must have a foreign key to a table that is already
 * in the query (the base table or an earlier entry in `joins`). The JOIN ... ON
 * condition is built from that foreign key's columns, so the AI still never
 * writes a join condition; it only names tables, and a name that doesn't connect
 * is rejected with a message saying which tables it *could* connect to.
 *
 * The list can branch: ["rental", "inventory", "customer"] joins customer to
 * payment (the first table in the query it has a foreign key to).
 *
 * Which foreign key, when there is a choice:
 *  - the earliest table already in the query wins (base table first), so the
 *    result doesn't depend on hidden search order;
 *  - between the same two tables, the conventionally named FK (<table>_id) wins,
 *    e.g. film → language uses language_id, not original_language_id.
 */

export interface JoinStep {
  /** Table being added to the query. */
  table: string;
  /** Table already in the query that it connects to. */
  joinedTo: string;
  /** Column pairs: table.columns[i] = joinedTo.joinedToColumns[i]. */
  columns: string[];
  joinedToColumns: string[];
  /** FK constraint used (for explanations / debugging). */
  via: string;
  /**
   * True when one `joinedTo` row can match SEVERAL `table` rows (the new table
   * holds the foreign key, e.g. film → film_category). Rows of the base table can
   * then appear more than once, which inflates SUM/COUNT.
   */
  fansOut: boolean;
}

export interface JoinPlan {
  baseTable: string;
  /** In join order: each step's `joinedTo` is the base table or an earlier step. */
  steps: JoinStep[];
}

export type JoinPathResult =
  | { ok: true; plan: JoinPlan }
  | { ok: false; issues: { index: number; message: string }[] };

export function checkJoinPath(schema: DatabaseSchema, baseTable: string, joins: string[]): JoinPathResult {
  const inQuery = [baseTable];
  const steps: JoinStep[] = [];
  const issues: { index: number; message: string }[] = [];

  joins.forEach((table, index) => {
    if (!Object.hasOwn(schema.tables, table)) return; // unknown names are reported by the validator
    if (inQuery.includes(table)) {
      issues.push({ index, message: `"${table}" is already in the query; list each table once.` });
      return;
    }

    // First table already in the query that has a foreign key with this one.
    for (const joinedTo of inQuery) {
      const fks = foreignKeysBetween(schema, table, joinedTo);
      if (fks.length === 0) continue;
      steps.push(toStep(schema, table, joinedTo, fks[0]));
      inQuery.push(table);
      return;
    }

    const neighbours = connectedTables(schema, table);
    issues.push({
      index,
      message:
        `"${table}" has no foreign key to any table before it (${inQuery.join(", ")}). ` +
        (neighbours.length
          ? `It connects to: ${neighbours.join(", ")}. Add the table(s) in between first.`
          : `It has no foreign keys at all (a view?), so it can't be joined.`)
    });
    inQuery.push(table); // keep checking the rest as if it were joined, to report everything at once
  });

  return issues.length ? { ok: false, issues } : { ok: true, plan: { baseTable, steps } };
}

/** Foreign keys linking two tables (either direction), conventional names first. */
function foreignKeysBetween(schema: DatabaseSchema, a: string, b: string): Relationship[] {
  const conventional = (r: Relationship) => r.fromColumns.length === 1 && r.fromColumns[0] === `${r.toTable}_id`;
  return schema.relationships
    .filter((r) => (r.fromTable === a && r.toTable === b) || (r.fromTable === b && r.toTable === a))
    .sort((x, y) => Number(conventional(y)) - Number(conventional(x)) || x.name.localeCompare(y.name));
}

function toStep(schema: DatabaseSchema, table: string, joinedTo: string, fk: Relationship): JoinStep {
  if (fk.fromTable === joinedTo) {
    // joinedTo holds the FK (rental.inventory_id → inventory): many-to-one, no extra rows
    return { table, joinedTo, columns: fk.toColumns, joinedToColumns: fk.fromColumns, via: fk.name, fansOut: false };
  }
  // the new table holds the FK (film_category.film_id → film): one film, many rows...
  // ...unless the FK is the new table's whole primary key (one-to-one).
  const pk = schema.tables[table]?.primaryKey ?? [];
  const oneToOne = pk.length === fk.fromColumns.length && fk.fromColumns.every((c) => pk.includes(c));
  return { table, joinedTo, columns: fk.fromColumns, joinedToColumns: fk.toColumns, via: fk.name, fansOut: !oneToOne };
}

/** Tables directly linked to `table` by a foreign key (for error hints). */
export function connectedTables(schema: DatabaseSchema, table: string): string[] {
  const names = new Set<string>();
  for (const r of schema.relationships) {
    if (r.fromTable === table && r.toTable !== table) names.add(r.toTable);
    if (r.toTable === table && r.fromTable !== table) names.add(r.fromTable);
  }
  return [...names].sort();
}
