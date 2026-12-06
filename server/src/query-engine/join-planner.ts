import type { DatabaseSchema } from "../database/schema-types";

/*
 * Join planning: how do we connect the base table to every other table the intent
 * mentions?
 *
 * The database's foreign keys form a graph: tables are nodes, each FK is an edge
 * (payment.customer_id → customer.customer_id). We walk that graph with BFS
 * (breadth-first search) starting from the base table.
 *
 * Why BFS:
 *  - It finds the SHORTEST path (fewest joins) to every table. Fewer joins = faster,
 *    and less chance of going through an unrelated table.
 *  - One BFS from the base table builds a "shortest-path tree". Taking every target's
 *    path from the SAME tree guarantees the paths agree with each other: a table that
 *    two paths share (e.g. customer on the way to both address and store) is joined
 *    once, through the same edge.
 *
 * Edges are followed in both directions (FK side → PK side and back), because a
 * question can start from either end ("payments per customer" vs "customers with
 * their payments").
 *
 * Ties: when two edges lead to the same table (film.language_id and
 * film.original_language_id both → language), we prefer the conventionally named FK
 * (<table>_id), then sort by name, so the plan is deterministic.
 */

export const MAX_JOIN_HOPS = 6;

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
   * True when one `joinedTo` row can match SEVERAL `table` rows (we walk from the
   * primary-key side to the foreign-key side, e.g. film → film_category). Rows of the
   * base table can then appear more than once, which inflates SUM/COUNT.
   */
  fansOut: boolean;
}

export interface JoinPlan {
  baseTable: string;
  /** In join order: each step's `joinedTo` is the base table or an earlier step. */
  steps: JoinStep[];
}

export type JoinPlanResult =
  | { ok: true; plan: JoinPlan }
  | { ok: false; unreachable: string[] };

interface Edge {
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
  via: string;
  /** FK column is named <pk table>_id, e.g. customer_id → customer. */
  conventional: boolean;
  fansOut: boolean;
}

function buildGraph(schema: DatabaseSchema): Map<string, Edge[]> {
  const graph = new Map<string, Edge[]>();
  const add = (edge: Edge) => {
    if (!graph.has(edge.from)) graph.set(edge.from, []);
    graph.get(edge.from)!.push(edge);
  };

  for (const r of schema.relationships) {
    const conventional = r.fromColumns.length === 1 && r.fromColumns[0] === `${r.toTable}_id`;
    // If the FK columns are the FK table's whole primary key, each PK row has at most
    // one match (one-to-one), so walking PK → FK does not multiply rows.
    const fkPrimaryKey = schema.tables[r.fromTable]?.primaryKey ?? [];
    const oneToOne =
      fkPrimaryKey.length === r.fromColumns.length && r.fromColumns.every((c) => fkPrimaryKey.includes(c));
    // FK side → PK side: many-to-one, never multiplies rows
    add({ from: r.fromTable, to: r.toTable, fromColumns: r.fromColumns, toColumns: r.toColumns, via: r.name, conventional, fansOut: false });
    // PK side → FK side: one-to-many
    add({ from: r.toTable, to: r.fromTable, fromColumns: r.toColumns, toColumns: r.fromColumns, via: r.name, conventional, fansOut: !oneToOne });
  }

  for (const edges of graph.values()) {
    edges.sort(
      (a, b) =>
        Number(b.conventional) - Number(a.conventional) ||
        a.to.localeCompare(b.to) ||
        a.via.localeCompare(b.via)
    );
  }
  return graph;
}

export function planJoins(
  schema: DatabaseSchema,
  baseTable: string,
  targets: Iterable<string>
): JoinPlanResult {
  const wanted = new Set([...targets].filter((t) => t !== baseTable));
  if (wanted.size === 0) return { ok: true, plan: { baseTable, steps: [] } };

  const graph = buildGraph(schema);

  // BFS: parent edge + depth for every reachable table
  const parent = new Map<string, Edge | null>([[baseTable, null]]);
  const depth = new Map<string, number>([[baseTable, 0]]);
  const queue = [baseTable];

  while (queue.length > 0) {
    const table = queue.shift()!;
    const d = depth.get(table)!;
    if (d >= MAX_JOIN_HOPS) continue;
    for (const edge of graph.get(table) ?? []) {
      if (parent.has(edge.to)) continue; // already reached by a path at least as short
      parent.set(edge.to, edge);
      depth.set(edge.to, d + 1);
      queue.push(edge.to);
    }
  }

  const unreachable = [...wanted].filter((t) => !parent.has(t));
  if (unreachable.length > 0) return { ok: false, unreachable };

  // Union of tree paths from each target back to the base table
  const needed = new Set<string>();
  for (const target of wanted) {
    for (let t = target; t !== baseTable; t = parent.get(t)!.from) needed.add(t);
  }

  // Join parents before children: sort by depth (then name, for stable output)
  const steps = [...needed]
    .sort((a, b) => depth.get(a)! - depth.get(b)! || a.localeCompare(b))
    .map((table): JoinStep => {
      const edge = parent.get(table)!;
      return {
        table,
        joinedTo: edge.from,
        columns: edge.toColumns,
        joinedToColumns: edge.fromColumns,
        via: edge.via,
        fansOut: edge.fansOut
      };
    });

  return { ok: true, plan: { baseTable, steps } };
}
