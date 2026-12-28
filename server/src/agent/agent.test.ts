import { describe, expect, it } from "vitest";
import type { LlmClient, LlmRequest } from "../ai/llmClient";
import { UnanswerableQuestionError } from "../ai/questionToIntent";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "../query-engine/__fixtures__/pagila-schema.json";
import type { OutputColumn } from "../query-engine/compiler";
import { fetchAnswer, offerAnswer, writeAnswer } from "../services/answerService";
import type { QuestionResult } from "../services/queryService";
import { checkReport, findUnsupportedNumbers, keepSupported, numbersIn } from "./checkNumbers";
import { stepToText, summaryLines } from "./facts";
import { buildAnalystGraph, MAX_QUERIES } from "./graph";
import type { AnalysisStep } from "./state";

const schema = fixture as DatabaseSchema;

const month: OutputColumn = { name: "month", category: "datetime", sourceTable: "payment", sourceColumn: "payment_date", bucket: "month" };
const revenue: OutputColumn = { name: "revenue", category: "number", sourceTable: "payment", sourceColumn: "amount", aggregate: "sum" };

function result(question: string, rows: Record<string, unknown>[], columns = [month, revenue], warnings: string[] = []): QuestionResult {
  return {
    question, rows, columns, warnings, rowCount: rows.length, limitReached: false, durationMs: 1,
    sql: { text: "", values: [] }, llm: { model: "fake", attempts: [] }, intent: {} as QuestionResult["intent"]
  };
}
const ROWS = [
  { month: "2024-08-01", revenue: 2464.21 },
  { month: "2024-09-01", revenue: 2146.4 },
  { month: "2024-10-01", revenue: 2797.03 }
];
const step = (question = "Revenue per month?"): AnalysisStep => ({ question, ok: true, result: result(question, ROWS) });

/** Scripted AI: answers by which node is asking. */
function fakeLlm(answers: { plan?: object[]; review?: object[]; explain?: object[] }) {
  const requests: { node: string; request: LlmRequest }[] = [];
  const llm: LlmClient = {
    async generateJson(request) {
      const node = request.system.includes("planning a short") ? "plan" : request.system.includes("in the middle") ? "review" : "explain";
      requests.push({ node, request: { ...request, messages: [...request.messages] } });
      const answer = answers[node as keyof typeof answers]?.shift();
      if (!answer) throw new Error(`No scripted answer for ${node}`);
      return { text: JSON.stringify(answer), model: "fake" };
    }
  };
  return { llm, requests, nodes: () => requests.map((r) => r.node) };
}
const GOOD = { headline: "Revenue rose to 2,797 in October.", findings: [{ text: "September was the lowest month at 2,146.40.", step: 1 }], explanations: [] };

async function run(answers: Parameters<typeof fakeLlm>[0], runQuestion?: (q: string) => Promise<QuestionResult>) {
  const fake = fakeLlm(answers);
  const asked: string[] = [];
  const graph = buildAnalystGraph({
    llm: fake.llm,
    schema,
    runQuestion: async (q) => {
      asked.push(q);
      return runQuestion ? runQuestion(q) : result(q, ROWS);
    }
  });
  const state = await graph.invoke({ question: "Why did revenue change in 2024?" });
  return { state, asked, ...fake };
}

describe("analyst graph", () => {
  it("plan → queries → review → explain → check", async () => {
    const { state, asked, nodes } = await run({ plan: [{ questions: ["Q one?", "Q two?"] }], review: [{ questions: [] }], explain: [GOOD] });
    expect(asked).toEqual(["Q one?", "Q two?"]);
    expect(nodes()).toEqual(["plan", "review", "explain"]);
    expect(state.report).toEqual(GOOD);
  });

  it("asks more after seeing the results, and never the same question twice", async () => {
    const { asked, nodes } = await run({
      plan: [{ questions: ["Q one?"] }],
      review: [{ questions: ["q ONE", "Follow up?"] }, { questions: [] }],
      explain: [GOOD]
    });
    expect(asked).toEqual(["Q one?", "Follow up?"]);
    expect(nodes()).toEqual(["plan", "review", "review", "explain"]);
  });

  it(`stops after ${MAX_QUERIES} queries, however many the AI wants`, async () => {
    let n = 0;
    const more = () => ({ questions: [`More ${n++}?`, `More ${n++}?`] });
    const { asked } = await run({ plan: [{ questions: ["A a?", "B b?", "C c?", "D d?", "E e?"] }], review: [more(), more(), more(), more()], explain: [GOOD] });
    expect(asked).toHaveLength(MAX_QUERIES);
  });

  it("a failed query is a result too: the agent sees why and goes on", async () => {
    const { state, requests } = await run(
      { plan: [{ questions: ["Bad one?", "Good one?"] }], review: [{ questions: [] }], explain: [{ ...GOOD, findings: [{ text: "It fell.", step: 2 }] }] },
      async (q) => {
        if (q === "Bad one?") throw new UnanswerableQuestionError("There is no price history.");
        return result(q, ROWS);
      }
    );
    expect(state.steps.map((s) => s.ok)).toEqual([false, true]);
    expect(requests[1].request.messages[0].text).toContain("Could not be answered: There is no price history.");
    expect(state.report?.findings).toHaveLength(1);
  });

  it("ends without an explanation when no query worked", async () => {
    const { state, nodes } = await run({ plan: [{ questions: ["Bad?"] }], review: [{ questions: [] }] }, async () => {
      throw new UnanswerableQuestionError("No.");
    });
    expect(nodes()).toEqual(["plan", "review"]);
    expect(state.report).toBeUndefined();
  });

  it("stops at once when the question isn't about this data, or the AI service is down", async () => {
    await expect(run({ plan: [{ unanswerable: "No weather data." }] })).rejects.toThrow("No weather data.");
    await expect(run({ plan: [{ questions: ["Q one?"] }] }, async () => { throw new Error("connection lost"); })).rejects.toThrow("connection lost");
  });

  it("sends an invented number back once, with the reason", async () => {
    const bad = { ...GOOD, headline: "Revenue rose by 47%." };
    const { state, nodes, requests } = await run({ plan: [{ questions: ["Q one?"] }], review: [{ questions: [] }], explain: [bad, GOOD] });
    expect(nodes()).toEqual(["plan", "review", "explain", "explain"]);
    expect(requests[3].request.messages[0].text).toContain("headline: 47% does not appear in the results");
    expect(state.report).toEqual(GOOD);
  });

  it("drops what is still unsupported after the second draft", async () => {
    const bad = { headline: "Revenue fell by 47%.", findings: [{ text: "Down 47%.", step: 1 }, { text: "October reached 2,797.", step: 1 }], explanations: [{ text: "It halved to 1,234.", step: 1 }] };
    const { state } = await run({ plan: [{ questions: ["Q one?"] }], review: [{ questions: [] }], explain: [bad, bad] });
    expect(state.report).toEqual({ headline: "Here is what the data shows", findings: [{ text: "October reached 2,797.", step: 1 }], explanations: [] });
  });

  it("corrects an answer of the wrong shape once", async () => {
    const { nodes } = await run({ plan: [{ queries: ["x"] }, { questions: ["Q one?"] }], review: [{ questions: [] }], explain: [GOOD] });
    expect(nodes().filter((n) => n === "plan")).toHaveLength(2);
  });
});

describe("number check", () => {
  const steps = [step()];
  const bad = (text: string) => findUnsupportedNumbers(text, steps, "Why did revenue change in 2024?");

  it("reads numbers the way people write them", () => {
    expect(numbersIn("$26,505.44, 12.5K, 3 million and -9.2%").map((n) => n.value)).toEqual([26505.44, 12500, 3000000, 9.2]);
  });

  it("accepts real numbers in any rounding, years from the question, and counting words", () => {
    for (const ok of ["2,797.03", "2,797", "2.8K", "about 2,800".replace("2,800", "2.8 thousand"), "in 2024", "the top 3 months"]) {
      expect(bad(`It was ${ok}.`)).toEqual([]);
    }
  });

  it("rejects invented numbers, and small ones with a %", () => {
    expect(bad("It was 2,900.")).toEqual(["2,900"]);
    expect(bad("It fell 5%.")).toEqual(["5%"]);
  });

  it("accepts the summary that code calculated", () => {
    expect(bad("In total 7,407.64, up 13.5% from first to last.")).toEqual([]); // 2464.21 + 2146.40 + 2797.03
  });

  it("checks that a finding points to a step with a result", () => {
    const failed: AnalysisStep = { question: "x", ok: false, reason: "no" };
    const report = { headline: "Fine.", findings: [{ text: "Up.", step: 2 }, { text: "Up.", step: 9 }], explanations: [] };
    expect(checkReport(report, [step(), failed], "q")).toHaveLength(2);
    expect(keepSupported(report, [step(), failed], "q").findings).toEqual([]);
  });
});

describe("what the AI sees", () => {
  it("never adds up averages, changes or overlapping groups", () => {
    const avg = { ...revenue, aggregate: "avg" as const };
    expect(summaryLines([month, revenue], ROWS, false)[0]).toContain("total 7407.64");
    expect(summaryLines([month, revenue], ROWS, true)[0]).not.toContain("total");
    expect(summaryLines([month, avg], ROWS, false)[0]).not.toContain("total");
    expect(summaryLines([month, { ...revenue, role: "change" }], ROWS, false)[0]).not.toContain("total");
  });

  it("gives the largest group's share, so 'most' isn't a guess", () => {
    const country: OutputColumn = { name: "country", category: "text", sourceTable: "country", sourceColumn: "country" };
    const rows = [{ country: "Mexico", revenue: 43 }, { country: "India", revenue: 30 }, { country: "China", revenue: 27 }];
    expect(summaryLines([country, revenue], rows, false)[0]).toContain("the highest is 43% of the total");
    expect(summaryLines([month, revenue], ROWS, false)[0]).not.toContain("of the total"); // not for months
  });

  it("shows only the first rows of a long result, but summarizes all of them", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ month: `m${String(i).padStart(3, "0")}`, revenue: i }));
    const text = stepToText({ question: "q", ok: true, result: result("q", rows) }, 1);
    expect(text).toContain("(first 24 of 200 rows)");
    expect(text).toContain("highest 199 (m199)");
    expect(text.length).toBeLessThan(1500);
  });
});

describe("the answer under a single chart", () => {
  const chart = result("Revenue per month?", ROWS);
  const scripted = (...answers: string[]) => {
    const seen: string[] = [];
    const llm: LlmClient = {
      async generateJson({ messages }) {
        seen.push(messages[0].text);
        return { text: JSON.stringify({ answer: answers.shift() }), model: "fake" };
      }
    };
    return { llm, seen };
  };

  it("keeps a correct answer, with one AI call", async () => {
    const { llm, seen } = scripted("October was the best month with 2,797.03.");
    expect(await writeAnswer(chart, llm)).toBe("October was the best month with 2,797.03.");
    expect(seen).toHaveLength(1);
  });

  it("sends a wrong number back once, then drops only that sentence", async () => {
    const { llm, seen } = scripted("It was 9,999.", "October led with 2,797. That is 88% more. September was lowest.");
    expect(await writeAnswer(chart, llm)).toBe("October led with 2,797. September was lowest.");
    expect(seen[1]).toContain("9,999 does not appear in the results");
    expect(await writeAnswer(chart, scripted("It was 9,999.", "It was 8,888.").llm)).toBeNull();
  });

  it("needs no AI for an empty result", async () => {
    expect(await writeAnswer({ ...chart, rows: [], rowCount: 0 }, scripted().llm)).toContain("Nothing in the database");
  });

  it("is written on demand, once, and forgotten after a while", async () => {
    const { llm, seen } = scripted("October led with 2,797.");
    const id = offerAnswer(chart, llm, 0);
    expect(seen).toHaveLength(0);
    expect(await Promise.all([fetchAnswer(id, 1), fetchAnswer(id, 1)])).toEqual(Array(2).fill("October led with 2,797."));
    expect(seen).toHaveLength(1);
    expect(fetchAnswer(id, 11 * 60_000)).toBeUndefined();
    expect(fetchAnswer("unknown")).toBeUndefined();
  });
});
