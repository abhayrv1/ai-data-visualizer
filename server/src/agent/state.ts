import { Annotation } from "@langchain/langgraph";
import type { QuestionResult } from "../services/queryService";

/*
 * The agent's shared notebook. Every node reads it and returns only the parts it
 * wants to change; LangGraph merges them in.
 */

/** One question the agent asked the database, and what came back. */
export type AnalysisStep =
  | { question: string; ok: true; result: QuestionResult }
  /** Not fatal: the agent sees the reason and can try something else. */
  | { question: string; ok: false; reason: string };

export interface Finding {
  text: string;
  /** Which step (1 = first) the numbers come from. */
  step: number;
}

export interface AnalysisReport {
  headline: string;
  findings: Finding[];
  /** What each chart shows, for the text under it. */
  explanations: Finding[];
}

export const AgentState = Annotation.Root({
  /** What the user asked. */
  question: Annotation<string>,
  /** Smaller questions still to run. */
  queue: Annotation<string[]>({ reducer: (_old, next) => next, default: () => [] }),
  /** Results so far. Nodes return only NEW steps; this reducer appends them. */
  steps: Annotation<AnalysisStep[]>({ reducer: (old, added) => [...old, ...added], default: () => [] }),
  /** The explanation, once written. */
  report: Annotation<AnalysisReport | undefined>,
  /** What the number check found wrong with the report (empty = fine). */
  problems: Annotation<string[]>({ reducer: (_old, next) => next, default: () => [] }),
  /** How often the explanation was written (it gets one second chance). */
  drafts: Annotation<number>({ reducer: (_old, next) => next, default: () => 0 })
});

export type AgentStateType = typeof AgentState.State;
