import type { DatabaseSchema, TableInfo } from "../database/schema-types";

/*
 * Relevant-table selection for large schemas.
 *
 * Pagila has 23 tables, so the whole schema fits comfortably in the prompt. A real
 * company database can have hundreds: sending all of them is slow, expensive, and
 * makes the model more likely to pick a wrong table. So for big schemas we send only
 * the tables that look related to the question:
 *
 *   1. Score every table by word overlap with the question: a match on the table
 *      name counts most, matches on column names count a little.
 *   2. Keep the best matches (the "seeds").
 *   3. Add their direct foreign-key neighbours, because answers often need a
 *      lookup table the question doesn't name ("revenue per category" needs
 *      category even if you scored on "revenue").
 *   4. No match at all → fall back to the largest tables.
 *
 * This only trims the PROMPT. Validation and join planning still use the full
 * schema, so a join through a table that wasn't shown still works.
 *
 * Deliberately simple (no embeddings): deterministic, testable, free, and fast.
 */

/** Schemas up to this size are sent whole. */
export const FULL_SCHEMA_TABLE_LIMIT = 30;
/** Most tables sent for a big schema. */
export const MAX_PROMPT_TABLES = 15;
const MAX_SEEDS = 8;

const STOPWORDS = new Set([
  "the", "and", "for", "with", "per", "each", "every", "how", "many", "much", "what", "which", "who",
  "whose", "show", "list", "give", "get", "find", "all", "are", "was", "were", "has", "have", "had",
  "from", "into", "that", "this", "these", "those", "than", "then", "there", "their", "them", "they",
  "our", "your", "most", "least", "top", "number", "count", "total", "average", "avg", "sum", "between",
  "over", "under", "more", "less", "last", "first", "year", "years", "month", "months", "week", "day",
  "days", "today", "by", "of", "in", "on", "to", "is", "it", "me", "do", "did", "does", "not", "any"
]);

/** "categories" → "category", "classes" → "class", "orders" → "order". */
export function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(ses|xes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** "OrderItems" / "order_items" / "order items" → ["order", "item"] */
export function tokens(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map(stem);
}

function scoreTable(table: TableInfo, questionTokens: Set<string>): number {
  const nameTokens = new Set(tokens(table.name));
  let score = 0;

  for (const t of nameTokens) {
    if (questionTokens.has(t)) score += 5;
    // Partial match on longer words: "invoice" ~ "invoicing", "subscriber" ~ "subscription"
    else if (t.length >= 5 && [...questionTokens].some((q) => q.length >= 5 && (q.startsWith(t.slice(0, 5)) || t.startsWith(q.slice(0, 5))))) {
      score += 2;
    }
  }

  let columnHits = 0;
  for (const c of table.columns) {
    if (tokens(c.name).some((t) => questionTokens.has(t))) columnHits++;
  }
  score += Math.min(columnHits, 3);

  // Prefer real tables over views when tied (views can't be joined).
  if (score > 0 && table.kind === "table") score += 0.5;
  return score;
}

export function selectRelevantTables(schema: DatabaseSchema, question: string): string[] {
  const all = Object.values(schema.tables);
  if (all.length <= FULL_SCHEMA_TABLE_LIMIT) return all.map((t) => t.name);

  const questionTokens = new Set(tokens(question));
  const scored = all
    .map((table) => ({ table, score: scoreTable(table, questionTokens) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || b.table.estimatedRows - a.table.estimatedRows || a.table.name.localeCompare(b.table.name));

  // Nothing matched: show the biggest tables, which are usually the important ones.
  if (scored.length === 0) {
    return [...all]
      .sort((a, b) => b.estimatedRows - a.estimatedRows || a.name.localeCompare(b.name))
      .slice(0, MAX_PROMPT_TABLES)
      .map((t) => t.name);
  }

  const selected = new Set(scored.slice(0, MAX_SEEDS).map((s) => s.table.name));

  // Add foreign-key neighbours of the seeds, best-scored and biggest first.
  const scoreOf = new Map(scored.map((s) => [s.table.name, s.score]));
  const neighbours = new Set<string>();
  for (const r of schema.relationships) {
    if (selected.has(r.fromTable) && !selected.has(r.toTable)) neighbours.add(r.toTable);
    if (selected.has(r.toTable) && !selected.has(r.fromTable)) neighbours.add(r.fromTable);
  }
  const ranked = [...neighbours]
    .filter((n) => Object.hasOwn(schema.tables, n))
    .sort(
      (a, b) =>
        (scoreOf.get(b) ?? 0) - (scoreOf.get(a) ?? 0) ||
        schema.tables[b].estimatedRows - schema.tables[a].estimatedRows ||
        a.localeCompare(b)
    );
  for (const name of ranked) {
    if (selected.size >= MAX_PROMPT_TABLES) break;
    selected.add(name);
  }

  // Then any remaining scored tables, if there's room.
  for (const { table } of scored) {
    if (selected.size >= MAX_PROMPT_TABLES) break;
    selected.add(table.name);
  }

  return [...selected];
}
