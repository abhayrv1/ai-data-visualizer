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
  now: Date = new Date()
): Promise<QuestionToIntentResult> {
  // Big schemas: only the tables related to the question go into the prompt.
  const tables = selectRelevantTables(schema, question);
  const total = Object.keys(schema.tables).length;
  const note =
    tables.length < total
      ? `(Showing the ${tables.length} of ${total} tables most related to this question. If it needs a table not shown here, answer "unanswerable".)\n\n`
      : "";
  const system = buildSystemPrompt(note + schemaToText(schema, { tables }), now);
  const jsonSchema = llmResponseJsonSchema();
  const messages: LlmMessage[] = [{ role: "user", text: buildUserMessage(question) }];
  const attempts: AttemptLog[] = [];
  let last: Extract<CheckResult, { ok: false }> | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { text: raw, model } = await llm.generateJson({ system, messages, jsonSchema });
    const result = checkResponse(raw, schema); // throws UnanswerableQuestionError / ClarificationNeededError

    if (result.ok) {
      attempts.push({ attempt, model, ok: true });
      return { intent: result.intent, attempts, model };
    }

    attempts.push({ attempt, model, ok: false, issues: result.issues });
    last = result;
    // Conversation continues: the model sees its own answer and what was wrong with it.
    messages.push({ role: "model", text: raw }, { role: "user", text: buildRetryMessage(result.issues) });
  }

  throw new IntentValidationError(last!.stage, last!.issues);
}

function checkResponse(raw: string, schema: DatabaseSchema): CheckResult {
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

  const intent = parsed.data.intent!;
  const issues = validateIntent(intent, schema);
  if (issues.length > 0) {
    // Paths point inside the intent; prefix so they match the JSON the model wrote.
    return { ok: false, stage: "schema", issues: issues.map((i) => ({ ...i, path: ["intent", ...i.path] })) };
  }
  return { ok: true, intent };
}

/** Tolerate ```json fences, which models occasionally add even in JSON mode. */
function stripCodeFence(text: string): string {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : text;
}
