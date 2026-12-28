import "dotenv/config";

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getLlmClient } from "../src/ai/llmClient";
import { AnalysisNeededError, ClarificationNeededError, questionToIntent, UnanswerableQuestionError } from "../src/ai/questionToIntent";
import { closePool } from "../src/database/connection";
import { closeUserConnections, registerDemoConnection } from "../src/database/registry";
import type { DatabaseSchema } from "../src/database/schema-types";
import { connectDatabase } from "../src/services/connectionService";

/*
 * Does the AI choose the right path?  npm run eval:routing
 *
 * Only the DECISION is tested here (one query or the agent); whether the answer is
 * right is the job of run.ts. The two mistakes are not equally bad, so they are
 * counted separately:
 *   - analysis for a simple question: slow, and 5-10 AI calls instead of 1
 *   - one query for a deep question:  a chart without the explanation (the user can
 *     still click "Analyze deeper")
 *
 * None of these questions is an example in the prompt.
 */
type Route = "single" | "analysis";
interface RoutingCase { db: "pagila" | "bookstore"; expect: Route; question: string }

const c = (db: RoutingCase["db"], expect: Route) => (question: string): RoutingCase => ({ db, expect, question });

export const ROUTING_CASES: RoutingCase[] = [
  // ---------- one query, although some of them sound like more ----------
  ...[
    "How many films are longer than 2 hours?",
    "Show revenue per month in 2023",
    "How did revenue change from 2023 to 2024?", // a comparison, not a cause
    "Compare rentals in 2025 with 2024 for each film rating",
    "What was the month over month growth of payments in 2024?",
    "Which film category had the biggest drop in revenue from 2023 to 2024?",
    "Which 10 customers spent the most, and how many rentals did they make?", // two measures, one table
    "What percentage of rentals comes from each store?",
    "Which films have never been rented?",
    "What is the average, highest and lowest payment?",
    "Show the trend of new rentals per quarter",
    "How are film lengths distributed across ratings?"
  ].map(c("pagila", "single")),
  ...[
    "What is the average order value per month?",
    "Which genre earns the most revenue?",
    "How have orders developed over time?",
    "How many customers ordered in 2024 but not in 2025?",
    "Compare the average book price per genre",
    "Which city has the most cancelled orders?"
  ].map(c("bookstore", "single")),

  // ---------- several queries ----------
  ...[
    "Why did revenue fall in September 2024?",
    "What caused the jump in payments in October 2024?",
    "What drove the change in rentals between 2023 and 2024?",
    "How is the rental business doing overall?",
    "Give me a report about our customers",
    "Explain what happened to revenue after July 2022",
    "Analyze the performance of our film categories",
    "Is our business getting better or worse, and what is behind it?",
    "why and which category grows most in recent years" // asked by a real user
  ].map(c("pagila", "analysis")),
  ...[
    "Why are so many orders cancelled?",
    "What explains the growth in sales in 2025?",
    "Give me an overview of the bookstore's sales",
    "Which genre grew fastest in 2025, and what is the reason?"
  ].map(c("bookstore", "analysis"))
];

const PARALLEL = 3;

async function main() {
  const schemas: Record<RoutingCase["db"], DatabaseSchema> = {
    pagila: await registerDemoConnection().getSchema(),
    bookstore: await (await connectDatabase({ connectionString: process.env.BOOKSTORE_DATABASE_URL, ssl: "auto", schema: "public" })).connection.getSchema()
  };
  const results: (RoutingCase & { got: string })[] = new Array(ROUTING_CASES.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let i = next++; i < ROUTING_CASES.length; i = next++) {
        const test = ROUTING_CASES[i];
        const got = await route(test.question, schemas[test.db]);
        results[i] = { ...test, got };
        console.log(`${got === test.expect ? "PASS" : "FAIL"} ${test.question}${got === test.expect ? "" : `  → ${got}, expected ${test.expect}`}`);
      }
    })
  );

  const line = (expect: Route, label: string) => {
    const group = results.filter((r) => r.expect === expect);
    return `| ${label} | ${group.length} | ${group.filter((r) => r.got === expect).length} |`;
  };
  const passed = results.filter((r) => r.got === r.expect).length;
  const failures = results.filter((r) => r.got !== r.expect).map((r) => `- ${r.question} → ${r.got}, expected ${r.expect}`);
  writeFileSync(
    join(__dirname, "ROUTING.md"),
    `# Routing results

Run on ${new Date().toISOString().slice(0, 10)}. Does the AI choose one query or the analyst agent correctly?

**${passed}/${results.length} (${((passed / results.length) * 100).toFixed(1)}%)**

| Expected | Questions | Right |
|---|---|---|
${line("single", "One query")}
${line("analysis", "Agent")}

## Mistakes

${failures.join("\n") || "None."}
`
  );
  console.log(`\nRouting: ${passed}/${results.length} → eval/ROUTING.md`);
}

async function route(question: string, schema: DatabaseSchema): Promise<string> {
  try {
    await questionToIntent(question, schema, getLlmClient(), { allowAnalysis: true });
    return "single";
  } catch (error) {
    if (error instanceof AnalysisNeededError) return "analysis";
    if (error instanceof UnanswerableQuestionError) return "unanswerable";
    if (error instanceof ClarificationNeededError) return "clarify";
    return `error (${(error as Error).name})`;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeUserConnections();
    await closePool();
  });
