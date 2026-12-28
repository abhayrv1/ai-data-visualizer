import { randomBytes } from "node:crypto";
import { z } from "zod";
import { askJson } from "../agent/askJson";
import { findUnsupportedNumbers } from "../agent/checkNumbers";
import { answerPrompt, investigationText } from "../agent/prompts";
import type { AnalysisStep } from "../agent/state";
import type { LlmClient } from "../ai/llmClient";
import type { QuestionResult } from "./queryService";

/*
 * The answer in words, under a single chart.
 *
 * It is written AFTER the chart is sent: the query response carries an `answerId`, and
 * the browser asks for the text separately. So the chart never waits for the extra AI
 * call, and if that call fails, only the sentence is missing.
 */

const Answer = z.strictObject({ answer: z.string().trim().min(3).max(600) });

/** One to three checked sentences, or null when nothing reliable could be written. */
export async function writeAnswer(result: QuestionResult, llm: LlmClient): Promise<string | null> {
  if (result.rows.length === 0) return "Nothing in the database matches this question.";

  const steps: AnalysisStep[] = [{ question: result.question, ok: true, result }];
  const user = investigationText(result.question, steps);
  let { answer } = await askJson(llm, Answer, { system: answerPrompt(), user });

  const wrong = findUnsupportedNumbers(answer, steps, result.question);
  if (wrong.length > 0) {
    ({ answer } = await askJson(llm, Answer, {
      system: answerPrompt(),
      user: `${user}\n\nYour previous answer was rejected: "${answer}"\n${wrong.join(", ")} does not appear in the results. Write it again using only numbers from the results.`
    }));
  }
  return keepTrueSentences(answer, steps, result.question);
}

/** Drop sentences with a number that isn't in the results. */
export function keepTrueSentences(text: string, steps: AnalysisStep[], question: string): string | null {
  // Split after . ! ? only before a capital, so "2.8K" and "St. 5" stay in one piece.
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z"“])/);
  const kept = sentences.filter((s) => findUnsupportedNumbers(s, steps, question).length === 0);
  return kept.length ? kept.join(" ") : null;
}

// ---------- answers waiting to be fetched ----------

const KEEP_MS = 10 * 60_000;
const MAX_WAITING = 200;

interface Waiting {
  expiresAt: number;
  write: () => Promise<string | null>;
  /** Set on the first request, so asking twice doesn't call the AI twice. */
  text?: Promise<string | null>;
}
const waiting = new Map<string, Waiting>();

/** Remember a result for a few minutes; nothing is sent to the AI until someone asks. */
export function offerAnswer(result: QuestionResult, llm: LlmClient, now = Date.now()): string {
  for (const [id, w] of waiting) if (w.expiresAt <= now || waiting.size >= MAX_WAITING) waiting.delete(id);
  const id = randomBytes(18).toString("base64url"); // unguessable: it gives access to a result
  waiting.set(id, { expiresAt: now + KEEP_MS, write: () => writeAnswer(result, llm) });
  return id;
}

/** The text; undefined if the id is unknown or too old. */
export function fetchAnswer(id: string, now = Date.now()): Promise<string | null> | undefined {
  const entry = waiting.get(id);
  if (!entry || entry.expiresAt <= now) return undefined;
  entry.text ??= entry.write().catch((error) => {
    entry.text = undefined; // e.g. AI over its limit: a later request may work
    throw error;
  });
  return entry.text;
}
