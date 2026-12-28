import type { Request, Response } from "express";
import { DatabaseError } from "pg";
import { z } from "zod";
import { LlmNotConfiguredError, LlmRequestError } from "../ai/llmClient";
import { getLlmClient } from "../ai/llmClient";
import { AnalysisNeededError, ClarificationNeededError, UnanswerableQuestionError } from "../ai/questionToIntent";
import { IntentValidationError } from "../query-engine/errors";
import { connectionOf } from "../middleware/resolveConnection";
import { fetchAnswer, offerAnswer } from "../services/answerService";
import { answerQuestion, runIntent } from "../services/queryService";

export const QuestionBody = z.strictObject({
  question: z.string().trim().min(3, "Question is too short").max(500, "Question is too long (max 500 characters)")
});

/**
 * POST /api/query   body: { "question": "Total revenue per month?" }
 * English question → LLM → intent → SQL → rows.
 */
export async function askQuestionHandler(req: Request, res: Response) {
  const body = QuestionBody.safeParse(req.body);
  if (!body.success) {
    sendInvalidQuestion(res, body.error);
    return;
  }

  try {
    const llm = getLlmClient();
    const result = await answerQuestion(body.data.question, connectionOf(res), llm, { allowAnalysis: true });
    // The chart goes out now; the browser fetches the answer in words with this id.
    res.json({ success: true, ...result, answerId: offerAnswer(result, llm) });
  } catch (error) {
    sendQueryError(res, error);
  }
}

/**
 * GET /api/query/answer/:id → { answer: string | null }
 * The answer in words for a result of the last minutes (see answerService).
 */
export async function answerTextHandler(req: Request, res: Response) {
  const text = fetchAnswer(String(req.params.id));
  if (!text) {
    res.status(404).json({ success: false, code: "answer_expired", message: "This answer is no longer available" });
    return;
  }
  try {
    res.json({ success: true, answer: await text });
  } catch (error) {
    sendQueryError(res, error);
  }
}

/**
 * POST /api/query/intent   body: a QueryIntent JSON
 *
 * Runs an intent directly, without the LLM. Useful for testing the engine and for
 * the frontend. Safe to expose: the intent goes through the same validation,
 * whitelist and read-only connection as LLM-generated ones.
 */
export async function runIntentHandler(req: Request, res: Response) {
  try {
    const result = await runIntent(req.body, connectionOf(res));
    res.json({ success: true, ...result });
  } catch (error) {
    sendQueryError(res, error);
  }
}

export function sendInvalidQuestion(res: Response, error: z.ZodError) {
  res.status(400).json({
    success: false,
    message: "Body must be { \"question\": string } (3–500 characters)",
    issues: IntentValidationError.fromZod(error).issues
  });
}

function sendQueryError(res: Response, error: unknown) {
  const { status, body } = describeQueryError(error);
  res.status(status).json(body);
}

/** HTTP status and safe message for anything the pipeline can throw. */
export function describeQueryError(error: unknown): { status: number; body: { success: false; code: string; message: string; [detail: string]: unknown } } {
  if (error instanceof UnanswerableQuestionError) {
    return { status: 422, body: { success: false, code: "unanswerable", message: error.reason } };
  }

  if (error instanceof AnalysisNeededError) {
    // Not a failure: the client continues with POST /api/analyze.
    return { status: 422, body: { success: false, code: "needs_analysis", message: error.reason } };
  }

  if (error instanceof ClarificationNeededError) {
    // Like "unanswerable": no query ran. The client shows the options as buttons.
    return { status: 422, body: {
      success: false,
      code: "needs_clarification",
      message: error.clarification.question,
      clarification: error.clarification
    } };
  }

  if (error instanceof IntentValidationError) {
    return { status: error.stage === "shape" ? 400 : 422, body: {
      success: false,
      code: "invalid_intent",
      message: "Could not build a valid query for this request",
      stage: error.stage,
      issues: error.issues
    } };
  }

  if (error instanceof LlmNotConfiguredError) {
    return { status: 503, body: { success: false, code: "llm_not_configured", message: error.message } };
  }

  if (error instanceof LlmRequestError) {
    console.error("LLM request failed:", error.message);
    // Vendor details (quota, key problems) stay in the server log.
    return { status: 502, body: { success: false, code: "llm_error", message: "The AI service could not process the question" } };
  }

  if (error instanceof DatabaseError && error.code === "57014") {
    // statement_timeout fired
    return { status: 504, body: { success: false, code: "timeout", message: "The query took too long and was cancelled" } };
  }

  console.error("Query failed:", error);
  // Don't leak database internals to the client; the server log has the details.
  return { status: 500, body: { success: false, code: "query_failed", message: "The query could not be executed" } };
}
