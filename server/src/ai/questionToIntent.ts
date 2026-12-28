import type { DatabaseSchema } from "../database/schema-types";
import { IntentValidationError, type IntentIssue } from "../query-engine/errors";
import type { QueryIntent } from "../query-engine/schema";
import { validateIntent } from "../query-engine/validator";
import type { LlmClient, LlmMessage } from "./llmClient";
import { buildRetryMessage, buildSystemPrompt, buildUserMessage } from "./prompt";
import { dropNulls, LlmResponse, llmResponseJsonSchema, type Clarification } from "./responseSchema";
import { schemaToText } from "./schemaToText";
import { selectRelevantTables } from "./selectTables";

/*
 * Question → validated QueryIntent.
 *
 *   1. Ask the LLM (system prompt with schema + examples, structured JSON output).
 *   2. Check the answer in three steps:
 *        JSON.parse  →  Zod shape (LlmResponse)  →  meaning (validateIntent vs real schema)
 *   3. If anything fails, send the exact errors back and ask ONCE more.
 *      LLMs fix most mistakes when told precisely what was wrong ("column titel does
 *      not exist, did you mean title?"). More retries rarely help and cost latency + money.
 *      A valid intent that ignores the year in the question gets the same second
 *      chance (but is still used if the retry is no better).
 *   4. Still wrong → give up with the errors (HTTP 422). Never "repair" the JSON ourselves.
 */

export const MAX_ATTEMPTS = 2;

/** The model said the question can't be answered from this database. */
export class UnanswerableQuestionError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "UnanswerableQuestionError";
  }
}

/** The question is ambiguous; the model offers complete questions to choose from. */
export class ClarificationNeededError extends Error {
  constructor(public readonly clarification: Clarification) {
    super(clarification.question);
    this.name = "ClarificationNeededError";
  }
}

/** One query can't answer this; it needs the analyst agent. */
export class AnalysisNeededError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "AnalysisNeededError";
  }
}

export interface QuestionOptions {
  /**
   * May the model hand the question to the agent? Off by default, and always off for
   * the agent's own questions: otherwise it could call itself forever.
   */
  allowAnalysis?: boolean;
  now?: Date;
}

export interface AttemptLog {
  attempt: number;
  /** Model that produced this answer (can differ between attempts after a fallback). */
  model: string;
  ok: boolean;
  issues?: IntentIssue[];
}

export interface QuestionToIntentResult {
  intent: QueryIntent;
  attempts: AttemptLog[];
  model: string;
}

type CheckResult =
  | { ok: true; intent: QueryIntent }
  | { ok: false; stage: "shape" | "schema"; issues: IntentIssue[] };

export async function questionToIntent(
  question: string,
  schema: DatabaseSchema,
  llm: LlmClient,
  { allowAnalysis = false, now = new Date() }: QuestionOptions = {}
): Promise<QuestionToIntentResult> {
  // Big schemas: only the tables related to the question go into the prompt.
  const tables = selectRelevantTables(schema, question);
  const total = Object.keys(schema.tables).length;
  const note =
    tables.length < total
      ? `(Showing the ${tables.length} of ${total} tables most related to this question. If it needs a table not shown here, answer "unanswerable".)\n\n`
      : "";
  const system = buildSystemPrompt(note + schemaToText(schema, { tables }), now, { allowAnalysis });
  const jsonSchema = llmResponseJsonSchema();
  const messages: LlmMessage[] = [{ role: "user", text: buildUserMessage(question) }];
  const attempts: AttemptLog[] = [];
  let last: Extract<CheckResult, { ok: false }> | null = null;
  /** Valid, but probably missing something; used if the retry doesn't improve on it. */
  let fallback: { intent: QueryIntent; model: string } | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { text: raw, model } = await llm.generateJson({ system, messages, jsonSchema });
    let result: CheckResult;
    try {
      result = checkResponse(raw, schema, allowAnalysis); // throws UnanswerableQuestionError / ClarificationNeededError
    } catch (error) {
      if (fallback) break; // the first answer was usable; don't lose it to a change of mind
      throw error;
    }

    const missingYear = result.ok && attempt < MAX_ATTEMPTS ? missingYearIssue(question, result.intent) ?? missingPeriodIssue(question, result.intent) : undefined;
    if (result.ok && missingYear) {
      fallback = { intent: result.intent, model };
      result = { ok: false, stage: "schema", issues: [missingYear] };
    }

    if (result.ok) {
      attempts.push({ attempt, model, ok: true });
      return { intent: result.intent, attempts, model };
    }

    attempts.push({ attempt, model, ok: false, issues: result.issues });
    last = result;
    // Conversation continues: the model sees its own answer and what was wrong with it.
    messages.push({ role: "model", text: raw }, { role: "user", text: buildRetryMessage(result.issues) });
  }

  if (fallback) return { ...fallback, attempts };
  throw new IntentValidationError(last!.stage, last!.issues);
}

/**
 * "...in 2024" but no 2024 anywhere in the intent: the model forgot the date filter,
 * and the user would get all years without noticing. One of several named years is
 * enough ("2024 against 2023" with growth filters only 2024), and "after 2023" may
 * correctly appear as 2024-01-01.
 */
export function missingYearIssue(question: string, intent: QueryIntent): IntentIssue | undefined {
  const years = [...new Set(question.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  if (years.length === 0) return undefined;
  const json = JSON.stringify(intent);
  if (years.some((y) => json.includes(y) || json.includes(String(Number(y) + 1)))) return undefined;
  return {
    path: ["intent", "filters"],
    message: `The question names ${years.join(" and ")}, but the intent has no filter for it. Add the date filters (gte start, lt day after the end) and keep everything else.`
  };
}

/** "last 2 years", "this month", "recent years", but not "last 5 orders". */
const RELATIVE_PERIOD = /\b(?:last|past|recent|this|current)\s+(?:\w+\s+){0,2}?(?:day|week|month|quarter|year)s?\b/i;

/** The same for a relative period: "revenue in the last 2 years" without any date in the intent. */
export function missingPeriodIssue(question: string, intent: QueryIntent): IntentIssue | undefined {
  const phrase = question.match(RELATIVE_PERIOD)?.[0];
  if (!phrase || intent.comparePeriods || intent.growth) return undefined;
  const filters = [...intent.filters, ...intent.related.flatMap((r) => r.filters)];
  if (filters.some((f) => "value" in f && typeof f.value === "string" && /^\d{4}-\d{2}/.test(f.value))) return undefined;
  return {
    path: ["intent", "filters"],
    message: `The question asks about "${phrase}", but the intent has no date filter. Add gte start and lt end, counting back from the end of the data in that date column, and keep everything else.`
  };
}

function checkResponse(raw: string, schema: DatabaseSchema, allowAnalysis: boolean): CheckResult {
  let json: unknown;
  try {
    json = JSON.parse(stripCodeFence(raw));
  } catch {
    return {
      ok: false,
      stage: "shape",
      issues: [{ path: [], message: "Response was not valid JSON. Return a single JSON object only." }]
    };
  }

  const parsed = LlmResponse.safeParse(dropNulls(json));
  if (!parsed.success) {
    return { ok: false, stage: "shape", issues: IntentValidationError.fromZod(parsed.error).issues };
  }

  if (parsed.data.unanswerable) throw new UnanswerableQuestionError(parsed.data.unanswerable);
  if (parsed.data.clarify) throw new ClarificationNeededError(parsed.data.clarify);

  if (parsed.data.analyze) {
    if (allowAnalysis) throw new AnalysisNeededError(parsed.data.analyze);
    return { ok: false, stage: "shape", issues: [{ path: ["analyze"], message: 'Not available here. Answer with an "intent" for one query, or "unanswerable".' }] };
  }

  const intent = parsed.data.intent!;
  const issues = validateIntent(intent, schema);
  if (issues.length > 0) {
    // Paths point inside the intent; prefix so they match the JSON the model wrote.
    return { ok: false, stage: "schema", issues: issues.map((i) => ({ ...i, path: ["intent", ...i.path] })) };
  }
  return { ok: true, intent };
}

/** Tolerate ```json fences, which models occasionally add even in JSON mode. */
export function stripCodeFence(text: string): string {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : text;
}
