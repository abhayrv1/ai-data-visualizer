import type { DbConnection } from "../database/registry";
import type { DatabaseSchema } from "../database/schema-types";
import { getLlmClient, type LlmClient } from "../ai/llmClient";
import { questionToIntent, type AttemptLog, type QuestionOptions } from "../ai/questionToIntent";
import { compileIntent, type OutputColumn } from "../query-engine/compiler";
import { IntentValidationError } from "../query-engine/errors";
import { QueryIntent } from "../query-engine/schema";

export interface QueryResult {
  intent: QueryIntent;
  sql: { text: string; values: unknown[] };
  columns: OutputColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  /**
   * True when OUR default row cap cut the result short, so there may be more rows.
   * A limit the question asked for ("top 10") is the answer, not a truncation.
   */
  limitReached: boolean;
  /** Caveats about the numbers (e.g. rows counted in several groups after a join). */
  warnings: string[];
  durationMs: number;
}

export interface QuestionResult extends QueryResult {
  question: string;
  llm: { model: string; attempts: AttemptLog[] };
}

/** Compile a validated intent and run it read-only on the given database. */
async function executeIntent(
  intent: QueryIntent,
  schema: DatabaseSchema,
  connection: DbConnection
): Promise<QueryResult> {
  const compiled = compileIntent(intent, schema);

  const started = performance.now();
  // READ ONLY transaction + statement_timeout, whatever role the connection uses.
  const result = await connection.query(compiled.text, compiled.values);
  const durationMs = Math.round(performance.now() - started);

  return {
    intent,
    sql: { text: compiled.text, values: compiled.values },
    columns: compiled.columns,
    rows: result.rows,
    rowCount: result.rowCount ?? result.rows.length,
    limitReached: intent.limit === undefined && result.rows.length >= compiled.limit,
    warnings: compiled.warnings,
    durationMs
  };
}

/**
 * Intent JSON (untrusted) → validated → SQL → rows. No LLM involved.
 * Throws IntentValidationError for bad intents; lets database errors propagate.
 */
export async function runIntent(rawIntent: unknown, connection: DbConnection): Promise<QueryResult> {
  const parsed = QueryIntent.safeParse(rawIntent);
  if (!parsed.success) throw IntentValidationError.fromZod(parsed.error);
  return executeIntent(parsed.data, await connection.getSchema(), connection);
}

/**
 * English question → LLM → validated intent (with one retry) → SQL → rows.
 *
 * Throws AnalysisNeededError (only with allowAnalysis), UnanswerableQuestionError, IntentValidationError (still invalid after the
 * retry), LlmNotConfiguredError / LlmRequestError, or database errors.
 */
export async function answerQuestion(
  question: string,
  connection: DbConnection,
  llm: LlmClient = getLlmClient(),
  options: QuestionOptions = {}
): Promise<QuestionResult> {
  const schema = await connection.getSchema();
  const { intent, attempts, model } = await questionToIntent(question, schema, llm, options);
  const result = await executeIntent(intent, schema, connection);
  return { question, llm: { model, attempts }, ...result };
}
