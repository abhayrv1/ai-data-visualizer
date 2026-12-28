import { getLlmClient, type LlmClient } from "../ai/llmClient";
import { UnanswerableQuestionError } from "../ai/questionToIntent";
import { buildAnalystGraph } from "../agent/graph";
import type { AnalysisReport, AnalysisStep } from "../agent/state";
import type { DbConnection } from "../database/registry";
import { answerQuestion } from "./queryService";

/** What the browser hears while the agent works, one JSON line each. */
export type AnalysisEvent =
  /** Questions the agent will ask next (first plan, or added after a review). */
  | { type: "plan"; questions: string[] }
  | { type: "step"; step: AnalysisStep }
  /** All queries done; the explanation is being written. */
  | { type: "explaining" }
  | { type: "report"; report: AnalysisReport };

/**
 * Run the agent and report every node's result as it happens.
 *
 * LangGraph's "updates" stream yields { nodeName: whatThatNodeReturned } after each
 * node, which maps almost one to one onto the events the UI needs.
 */
export async function* analyzeQuestion(
  question: string,
  connection: DbConnection,
  options: { llm?: LlmClient; signal?: AbortSignal } = {}
): AsyncGenerator<AnalysisEvent> {
  const llm = options.llm ?? getLlmClient();
  const graph = buildAnalystGraph({
    llm,
    schema: await connection.getSchema(),
    runQuestion: (q) => answerQuestion(q, connection, llm)
  });

  let succeeded = 0;
  let lastReason = "";
  let report: AnalysisReport | undefined;

  const stream = await graph.stream({ question }, { streamMode: "updates", signal: options.signal, recursionLimit: 30 });
  for await (const update of stream) {
    if (update.plan) yield { type: "plan", questions: update.plan.queue };
    for (const step of update.query?.steps ?? []) {
      if (step.ok) succeeded++;
      else lastReason = step.reason;
      yield { type: "step", step };
    }
    if (update.review?.queue.length) yield { type: "plan", questions: update.review.queue };
    else if (update.review && succeeded > 0) yield { type: "explaining" };
    if (update.explain) report = update.explain.report;
    if (update.check?.report) report = update.check.report;
  }

  if (!report) throw new UnanswerableQuestionError(lastReason || "None of the queries for this question worked.");
  // Only the checked version leaves the server, never an unverified draft.
  yield { type: "report", report };
}
