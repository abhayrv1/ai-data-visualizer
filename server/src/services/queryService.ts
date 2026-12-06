import { pool } from "../database/connection";
import { getSchema } from "../database/schema-cache";
import { compileIntent, type OutputColumn } from "../query-engine/compiler";
import { IntentValidationError } from "../query-engine/errors";
import { QueryIntent } from "../query-engine/schema";

export interface QueryResult {
  intent: QueryIntent;
  sql: { text: string; values: unknown[] };
  columns: OutputColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  /** True when the result hit the LIMIT, so there may be more rows. */
  limitReached: boolean;
  durationMs: number;
}

/**
 * Intent JSON (untrusted) → validated → SQL → rows.
 *
 * Phase 4 will put the LLM in front of this: question → intent → runIntent().
 * Throws IntentValidationError for bad intents; lets database errors propagate.
 */
export async function runIntent(rawIntent: unknown): Promise<QueryResult> {
  const parsed = QueryIntent.safeParse(rawIntent);
  if (!parsed.success) throw IntentValidationError.fromZod(parsed.error);
  const intent = parsed.data;

  const schema = await getSchema();
  const compiled = compileIntent(intent, schema);

  const started = performance.now();
  // Runs on the read-only role with statement_timeout (see connection.ts).
  const result = await pool.query({ text: compiled.text, values: compiled.values });
  const durationMs = Math.round(performance.now() - started);

  return {
    intent,
    sql: { text: compiled.text, values: compiled.values },
    columns: compiled.columns,
    rows: result.rows,
    rowCount: result.rowCount ?? result.rows.length,
    limitReached: result.rows.length >= compiled.limit,
    durationMs
  };
}
