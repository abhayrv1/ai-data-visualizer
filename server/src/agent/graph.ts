import { END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import type { LlmClient } from "../ai/llmClient";
import { ClarificationNeededError, UnanswerableQuestionError } from "../ai/questionToIntent";
import { schemaToText } from "../ai/schemaToText";
import { selectRelevantTables } from "../ai/selectTables";
import type { DatabaseSchema } from "../database/schema-types";
import { IntentValidationError } from "../query-engine/errors";
import type { QuestionResult } from "../services/queryService";
import { askJson } from "./askJson";
import { checkReport, keepSupported } from "./checkNumbers";
import { explainPrompt, investigationText, planPrompt, reviewPrompt } from "./prompts";
import { AgentState, type AgentStateType, type AnalysisReport, type AnalysisStep } from "./state";

/*
 * The analyst agent as a LangGraph graph.
 *
 *   START → plan → query → review → explain → check → END
 *                   ↺ ▲      │        ▲         │
 *                     └ more ┘        └ fix once┘
 *
 *  plan     AI    splits the question into 1-3 smaller ones
 *  query    tool  answers ONE of them with the normal, safe pipeline
 *  review   AI    looks at the results: enough, or ask more?
 *  explain  AI    writes the answer
 *  check    code  every number must come from the results
 *
 * The AI decides WHAT to look at; the graph decides what may happen next. The limits
 * (queries, drafts) are ordinary code, so the agent can't loop forever.
 */

export const MAX_QUERIES = 5;
const MAX_DRAFTS = 2;

const Question = z.string().trim().min(3).max(300);
const Plan = z
  .strictObject({ questions: z.array(Question).max(6).optional(), unanswerable: z.string().trim().min(1).max(300).optional() })
  .refine((p) => Boolean(p.questions?.length) !== Boolean(p.unanswerable), {
    message: 'Return exactly one of "questions" (at least one) or "unanswerable"'
  });
const Review = z.strictObject({ questions: z.array(Question).max(6) });
const Finding = z.strictObject({ text: z.string().trim().min(3).max(600), step: z.number().int().min(1) });
const Report = z.strictObject({
  headline: z.string().trim().min(3).max(400),
  findings: z.array(Finding).min(1).max(6),
  explanations: z.array(Finding).max(MAX_QUERIES).default([])
});

export interface AgentDeps {
  llm: LlmClient;
  schema: DatabaseSchema;
  /** The agent's only tool: a question in, checked read-only results out. */
  runQuestion: (question: string) => Promise<QuestionResult>;
  now?: Date;
}

export function buildAnalystGraph({ llm, schema, runQuestion, now = new Date() }: AgentDeps) {
  const schemaTextFor = (question: string) => schemaToText(schema, { tables: selectRelevantTables(schema, question) });

  // ---------- nodes ----------

  async function plan(state: AgentStateType) {
    const answer = await askJson(llm, Plan, {
      system: planPrompt(schemaTextFor(state.question), now),
      user: `<<<\n${state.question}\n>>>`
    });
    if (answer.unanswerable) throw new UnanswerableQuestionError(answer.unanswerable);
    return { queue: newQuestions(answer.questions!, []).slice(0, 3) };
  }

  async function query(state: AgentStateType) {
    const [question, ...queue] = state.queue;
    let step: AnalysisStep;
    try {
      step = { question, ok: true, result: await runQuestion(question) };
    } catch (error) {
      const reason = failureReason(error);
      if (reason === undefined) throw error; // AI service or database down: stop
      step = { question, ok: false, reason };
    }
    return { queue, steps: [step] };
  }

  async function review(state: AgentStateType) {
    const left = MAX_QUERIES - state.steps.length;
    if (left <= 0) return { queue: [] };
    const answer = await askJson(llm, Review, {
      system: reviewPrompt(schemaTextFor(state.question), left),
      user: investigationText(state.question, state.steps)
    });
    return { queue: newQuestions(answer.questions, state.steps).slice(0, Math.min(left, 2)) };
  }

  async function explain(state: AgentStateType) {
    const feedback = state.problems.length
      ? `\n\nYour previous answer was rejected:\n${JSON.stringify(state.report)}\nProblems:\n- ${state.problems.join("\n- ")}\nWrite it again using only numbers from the results.`
      : "";
    const report = await askJson(llm, Report, {
      system: explainPrompt(),
      user: investigationText(state.question, state.steps) + feedback
    });
    return { report, drafts: state.drafts + 1 };
  }

  function check(state: AgentStateType): { problems: string[]; report?: AnalysisReport } {
    const problems = checkReport(state.report!, state.steps, state.question);
    if (problems.length === 0) return { problems };
    if (state.drafts < MAX_DRAFTS) return { problems };
    // Still wrong after a second try: leave out what can't be backed up.
    return { problems: [], report: keepSupported(state.report!, state.steps, state.question) };
  }

  // ---------- edges ----------

  const afterQuery = (state: AgentStateType) => (state.queue.length > 0 ? "query" : "review");

  const afterReview = (state: AgentStateType) => {
    if (state.queue.length > 0) return "query";
    // Nothing worked: there is nothing to explain.
    return state.steps.some((s) => s.ok) ? "explain" : END;
  };

  const afterCheck = (state: AgentStateType) => (state.problems.length > 0 ? "explain" : END);

  return new StateGraph(AgentState)
    .addNode("plan", plan)
    .addNode("query", query)
    .addNode("review", review)
    .addNode("explain", explain)
    .addNode("check", check)
    .addEdge(START, "plan")
    .addEdge("plan", "query")
    .addConditionalEdges("query", afterQuery, ["query", "review"])
    .addConditionalEdges("review", afterReview, ["query", "explain", END])
    .addEdge("explain", "check")
    .addConditionalEdges("check", afterCheck, ["explain", END])
    .compile();
}

/** Drop repeats: of each other and of questions already asked. */
function newQuestions(questions: string[], asked: AnalysisStep[]): string[] {
  const key = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const seen = new Set(asked.map((s) => key(s.question)));
  return questions.filter((q) => !seen.has(key(q)) && seen.add(key(q)));
}

/** Why this one query didn't work, for the agent; undefined = a problem it can't work around. */
function failureReason(error: unknown): string | undefined {
  if (error instanceof UnanswerableQuestionError) return error.reason;
  if (error instanceof ClarificationNeededError) {
    return `The question was ambiguous. Clearer versions: ${error.clarification.options.join(" / ")}`;
  }
  if (error instanceof IntentValidationError) return "It could not be turned into a valid query. Ask it in a simpler way.";
  if ((error as { code?: unknown } | null)?.code === "57014") return "The query took too long. Ask for less data or a shorter period.";
  return undefined;
}
