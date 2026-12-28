import { describe, expect, it } from "vitest";
import type { DatabaseSchema } from "../database/schema-types";
import fixture from "../query-engine/__fixtures__/pagila-schema.json";
import { IntentValidationError } from "../query-engine/errors";
import type { LlmClient, LlmReply, LlmRequest } from "./llmClient";
import { AnalysisNeededError, ClarificationNeededError, MAX_ATTEMPTS, questionToIntent, UnanswerableQuestionError } from "./questionToIntent";

const schema = fixture as DatabaseSchema;

/** Fake LLM: returns scripted replies in order and records every request. */
class FakeLlm implements LlmClient {
  readonly requests: LlmRequest[] = [];
  constructor(private readonly replies: string[]) {}
  async generateJson(request: LlmRequest): Promise<LlmReply> {
    // copy: the pipeline keeps appending to the same messages array
    this.requests.push({ ...request, messages: [...request.messages] });
    const reply = this.replies.shift();
    if (reply === undefined) throw new Error("FakeLlm ran out of replies");
    return { text: reply, model: "fake-model" };
  }
}

const GOOD = JSON.stringify({
  intent: {
    table: "film",
    select: [{ column: "rating" }, { column: "*", aggregate: "count", alias: "films" }],
    groupBy: [{ column: "rating" }],
    orderBy: [{ field: "films", direction: "desc" }]
  }
});

describe("questionToIntent", () => {
  it("returns the intent when the first answer is valid", async () => {
    const llm = new FakeLlm([GOOD]);
    const result = await questionToIntent("How many films per rating?", schema, llm);

    expect(result.intent.table).toBe("film");
    expect(result.attempts).toEqual([{ attempt: 1, model: "fake-model", ok: true }]);
    expect(result.model).toBe("fake-model");
    expect(llm.requests).toHaveLength(1);

    const req = llm.requests[0];
    expect(req.system).toContain("## film");
    expect(req.system).toContain("one of: G | PG | PG-13 | R | NC-17");
    expect(req.messages[0].text).toContain("How many films per rating?");
    expect(req.jsonSchema).toBeTruthy();
  });

  it("retries with the exact schema errors, then succeeds", async () => {
    const wrongColumn = JSON.stringify({
      intent: { table: "film", select: [{ column: "titel" }] }
    });
    const llm = new FakeLlm([wrongColumn, GOOD]);
    const result = await questionToIntent("List films", schema, llm);

    expect(result.attempts.map((a) => a.ok)).toEqual([false, true]);
    expect(llm.requests).toHaveLength(2);

    // Second request = original question + model's wrong answer + the error feedback
    const retry = llm.requests[1].messages;
    expect(retry.map((m) => m.role)).toEqual(["user", "model", "user"]);
    expect(retry[1].text).toBe(wrongColumn);
    expect(retry[2].text).toContain('Column "titel" does not exist');
    expect(retry[2].text).toContain('Did you mean "title"?');
  });

  it("retries when the reply is not JSON at all", async () => {
    const llm = new FakeLlm(["Sure! Here is your query: SELECT ...", GOOD]);
    const result = await questionToIntent("How many films per rating?", schema, llm);
    expect(result.attempts[0].issues?.[0].message).toContain("not valid JSON");
    expect(result.attempts[1].ok).toBe(true);
  });

  it("retries on shape errors (e.g. raw SQL smuggled in)", async () => {
    const llm = new FakeLlm([JSON.stringify({ sql: "SELECT * FROM film" }), GOOD]);
    const result = await questionToIntent("All films", schema, llm);
    expect(result.attempts[0].ok).toBe(false);
    expect(result.attempts[1].ok).toBe(true);
  });

  it(`gives up after ${MAX_ATTEMPTS} attempts with the last errors`, async () => {
    const bad = JSON.stringify({ intent: { table: "films", select: [{ column: "title" }] } });
    const llm = new FakeLlm([bad, bad, bad]);

    await expect(questionToIntent("List films", schema, llm)).rejects.toSatisfy((error) => {
      expect(error).toBeInstanceOf(IntentValidationError);
      const e = error as IntentValidationError;
      expect(e.stage).toBe("schema");
      expect(e.issues[0].path).toEqual(["intent", "table"]);
      return true;
    });
    expect(llm.requests).toHaveLength(MAX_ATTEMPTS);
  });

  it("surfaces 'unanswerable' immediately, without retrying", async () => {
    const llm = new FakeLlm([JSON.stringify({ unanswerable: "Needs several tables." })]);
    await expect(questionToIntent("Revenue per category?", schema, llm)).rejects.toThrow(
      UnanswerableQuestionError
    );
    expect(llm.requests).toHaveLength(1);
  });

  it("tolerates code fences and null fields", async () => {
    const withNulls = JSON.stringify({
      intent: { table: "film", select: [{ column: "title", alias: null }], limit: null },
      unanswerable: null
    });
    const llm = new FakeLlm(["```json\n" + withNulls + "\n```"]);
    const result = await questionToIntent("Film titles", schema, llm);
    expect(result.intent.select).toEqual([{ column: "title" }]);
  });

  it("rejects an answer that has both intent and unanswerable", async () => {
    const both = JSON.stringify({ ...JSON.parse(GOOD), unanswerable: "hmm" });
    const llm = new FakeLlm([both, GOOD]);
    const result = await questionToIntent("Films per rating", schema, llm);
    expect(result.attempts[0].issues?.[0].message).toContain('exactly one of "intent", "unanswerable", "clarify" or "analyze"');
  });

  it("returns the options when the question is ambiguous, without retrying", async () => {
    const clarify = {
      question: "Best by what?",
      options: ["Top 10 customers by total amount paid?", "Top 10 customers by number of rentals?"]
    };
    const llm = new FakeLlm([JSON.stringify({ clarify })]);
    const error = await questionToIntent("Best customers?", schema, llm).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClarificationNeededError);
    expect((error as ClarificationNeededError).clarification).toEqual(clarify);
    expect(llm.requests).toHaveLength(1);
  });

  it("asks again when a clarification has only one option", async () => {
    const one = JSON.stringify({ clarify: { question: "Which?", options: ["Only this one?"] } });
    const llm = new FakeLlm([one, GOOD]);
    const result = await questionToIntent("Best customers?", schema, llm);
    expect(result.attempts.map((a) => a.ok)).toEqual([false, true]);
  });

  describe("choosing between one query and the agent", () => {
    const analyze = JSON.stringify({ analyze: "Finding a cause needs several comparisons." });

    it("hands over with the reason, in one AI call", async () => {
      const llm = new FakeLlm([analyze]);
      const error = await questionToIntent("Why did revenue drop?", schema, llm, { allowAnalysis: true }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AnalysisNeededError);
      expect((error as AnalysisNeededError).reason).toContain("Finding a cause");
      expect(llm.requests).toHaveLength(1);
      expect(llm.requests[0].system).toContain("One query or several?");
    });

    it("never offers it to the agent's own questions, and refuses it there (no endless loop)", async () => {
      const llm = new FakeLlm([analyze, GOOD]);
      const result = await questionToIntent("Films per rating", schema, llm);
      expect(result.intent.table).toBe("film");
      expect(llm.requests[0].system).not.toContain("analyze");
      expect(llm.requests[1].messages.at(-1)?.text).toContain("Not available here");
    });
  });

  describe("a year in the question that the intent ignores", () => {
    const intent = (filters: object[]) =>
      JSON.stringify({ intent: { table: "rental", select: [{ column: "*", aggregate: "count", alias: "n" }], filters } });
    const in2024 = intent([{ column: "rental_date", op: "gte", value: "2024-01-01" }, { column: "rental_date", op: "lt", value: "2025-01-01" }]);

    it("asks again, naming the year", async () => {
      const llm = new FakeLlm([intent([]), in2024]);
      const result = await questionToIntent("How many rentals in 2024?", schema, llm);
      expect(result.intent.filters).toHaveLength(2);
      expect(llm.requests[1].messages.at(-1)?.text).toContain("The question names 2024");
    });

    it("keeps the first answer if the retry is worse", async () => {
      for (const second of ["not json", JSON.stringify({ unanswerable: "Hmm." }), intent([])]) {
        const result = await questionToIntent("How many rentals in 2024?", schema, new FakeLlm([intent([]), second]));
        expect(result.intent.table).toBe("rental");
      }
    });

    it("does the same for 'the last 2 years', but not for 'the last 5 rentals'", async () => {
      for (const q of ["Rentals in the last 2 years?", "How many rentals this month?", "Rentals in recent years"]) {
        const llm = new FakeLlm([intent([]), in2024]);
        expect((await questionToIntent(q, schema, llm)).intent.filters).toHaveLength(2);
        expect(llm.requests[1].messages.at(-1)?.text).toContain("no date filter");
      }
      for (const [q, answer] of [["Show the last 5 rentals", intent([])], ["Rentals in the past year", in2024]]) {
        const llm = new FakeLlm([answer]);
        await questionToIntent(q, schema, llm);
        expect(llm.requests).toHaveLength(1);
      }
    });

    it("is satisfied by one of the years, and by the day after 'after 2023'", async () => {
      for (const q of ["Rentals in 2024 against 2022?", "Rentals after 2023?"]) {
        const llm = new FakeLlm([in2024]);
        await questionToIntent(q, schema, llm);
        expect(llm.requests).toHaveLength(1);
      }
    });
  });
});
