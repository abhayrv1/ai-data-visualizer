import type { Request, Response } from "express";
import { AgentAnswerError } from "../agent/askJson";
import { connectionOf } from "../middleware/resolveConnection";
import { analyzeQuestion } from "../services/analysisService";
import { describeQueryError, QuestionBody, sendInvalidQuestion } from "./queryController";

/**
 * POST /api/analyze   body: { "question": "Why did revenue drop in September 2024?" }
 *
 * Answers with a stream of JSON lines (NDJSON), so the user sees each step as soon as
 * it is done. (Server-Sent Events would also stream, but browsers' EventSource can't
 * send a POST body or our X-Connection-Id header.)
 */
export async function analyzeHandler(req: Request, res: Response) {
  const body = QuestionBody.safeParse(req.body);
  if (!body.success) {
    sendInvalidQuestion(res, body.error);
    return;
  }

  // The user left or pressed Stop: don't spend more AI calls on it.
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const send = (event: object) => {
    if (!res.headersSent) {
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no"); // hosting proxies: pass lines on immediately
    }
    res.write(JSON.stringify(event) + "\n");
  };

  try {
    for await (const event of analyzeQuestion(body.data.question, connectionOf(res), { signal: abort.signal })) {
      if (abort.signal.aborted) return;
      send(event);
    }
    res.end();
  } catch (error) {
    if (abort.signal.aborted) return;
    const { status, body: problem } =
      error instanceof AgentAnswerError
        ? { status: 502, body: { success: false, code: "llm_error", message: "The AI gave an answer that could not be used" } }
        : describeQueryError(error);
    // Before the first line a normal error response is possible; after it, the status is
    // already sent (200), so the error travels as the last line.
    if (res.headersSent) {
      send({ type: "error", ...problem });
      res.end();
    } else {
      res.status(status).json(problem);
    }
  }
}
