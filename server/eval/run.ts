import "dotenv/config";

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getLlmClient, LlmRequestError } from "../src/ai/llmClient";
import { AnalysisNeededError, ClarificationNeededError, UnanswerableQuestionError } from "../src/ai/questionToIntent";
import { closePool } from "../src/database/connection";
import { closeUserConnections, registerDemoConnection, type DbConnection } from "../src/database/registry";
import { IntentValidationError } from "../src/query-engine/errors";
import { connectDatabase } from "../src/services/connectionService";
import { answerQuestion } from "../src/services/queryService";
import { CASES, type Category, type EvalCase } from "./cases";
import { compareResults, type CompareResult } from "./compare";

/*
 * Accuracy benchmark.  npm run eval [-- options]
 *
 *   --reference        only run the reference SQL (check the benchmark itself, no AI calls)
 *   --only=s01,j03     run some cases
 *   --category=join    run one category
 *   --parallel=2       questions in flight at once
 *   --sql              show the SQL of failed questions
 *   --delay=2500       pause between questions in ms (free Gemini tiers have per-minute limits)
 *
 * Every question goes through the real pipeline (prompt → Gemini → Zod → validator
 * → compiler → read-only SQL), exactly like the app. Writes eval/RESULTS.md and
 * eval/results.json.
 */

type Outcome = "answer" | "analysis" | "unanswerable" | "clarify" | "invalid" | "error";

interface CaseResult {
  id: string;
  db: EvalCase["db"];
  category: Category;
  question: string;
  pass: boolean;
  outcome: Outcome;
  reason?: string;
  sql?: string;
  model?: string;
  attempts?: number;
  ms: number;
}

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
  })
);
const DELAY_MS = Number(args.delay ?? 2500);
const PARALLEL = Number(args.parallel ?? 2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cases = CASES.filter(
    (c) =>
      (!args.only || args.only.split(",").includes(c.id)) && (!args.category || c.category === args.category)
  );
  const dbs = await openDatabases(cases);

  if (args.reference) {
    await checkReferences(cases, dbs);
    return;
  }

  // Workers take the next case from a shared queue; results keep the order of cases.ts.
  const results: CaseResult[] = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < cases.length; i = next++) {
      const c = cases[i];
      const result = await runCase(c, dbs[c.db]!);
      results[i] = result;
      const mark = result.pass ? "PASS" : "FAIL";
      console.log(`${mark} ${c.id.padEnd(4)} ${c.question}${result.pass ? "" : `\n      → ${result.outcome}: ${result.reason ?? ""}`}`);
      if (!result.pass && args.sql && result.sql) console.log(result.sql.replace(/^/gm, "      | ")); // --sql: show what ran
      await sleep(DELAY_MS);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  if (cases.length === CASES.length) {
    writeReports(results);
  } else {
    // A partial run is for checking a fix; it must not replace the published score.
    console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed (partial run, eval/RESULTS.md unchanged)`);
  }
}

async function openDatabases(cases: EvalCase[]): Promise<Partial<Record<EvalCase["db"], DbConnection>>> {
  const dbs: Partial<Record<EvalCase["db"], DbConnection>> = {};
  if (cases.some((c) => c.db === "pagila")) dbs.pagila = registerDemoConnection();
  if (cases.some((c) => c.db === "bookstore")) {
    const url = process.env.BOOKSTORE_DATABASE_URL;
    if (!url) throw new Error("BOOKSTORE_DATABASE_URL is not set (see server/.env.example)");
    // Same path as a user connecting their own database in the app.
    dbs.bookstore = (await connectDatabase({ connectionString: url, ssl: "auto", schema: "public" })).connection;
  }
  return dbs;
}

async function runCase(c: EvalCase, db: DbConnection, retried = false): Promise<CaseResult> {
  const base = { id: c.id, db: c.db, category: c.category, question: c.question };
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);

  let outcome: Outcome;
  let reason: string | undefined;
  let answer: Awaited<ReturnType<typeof answerQuestion>> | undefined;
  try {
    answer = await answerQuestion(c.question, db, getLlmClient(), { allowAnalysis: true }); // as in the app
    outcome = "answer";
  } catch (error) {
    if (error instanceof UnanswerableQuestionError) [outcome, reason] = ["unanswerable", error.reason];
    else if (error instanceof AnalysisNeededError) [outcome, reason] = ["analysis", error.reason];
    else if (error instanceof ClarificationNeededError) [outcome, reason] = ["clarify", error.clarification.options.join(" | ")];
    else if (error instanceof IntentValidationError) [outcome, reason] = ["invalid", error.issues.map((i) => i.message).join("; ")];
    else if (error instanceof LlmRequestError && !retried) {
      // Overloaded / rate limited: that's the provider, not the pipeline. Wait and try once more.
      console.log(`     (AI service busy on ${c.id}, retrying in 30 s)`);
      await sleep(30_000);
      return runCase(c, db, true);
    } else [outcome, reason] = ["error", error instanceof Error ? error.message : String(error)];
  }

  const extra = answer
    ? { sql: answer.sql.text, model: answer.llm.model, attempts: answer.llm.attempts.length }
    : {};

  if ("outcome" in c.expect) {
    const pass = (c.expect.outcome as Outcome[]).includes(outcome);
    return { ...base, ...extra, pass, outcome, reason: pass ? reason : (reason ?? "ran a query instead of refusing"), ms: ms() };
  }

  if (!answer) return { ...base, pass: false, outcome, reason, ms: ms() };
  // Several fair readings → passing any of them counts.
  let verdict: CompareResult = { match: false };
  for (const sql of [c.expect.sql].flat()) {
    const reference = await db.query(sql);
    verdict = compareResults(reference.rows, answer.rows, { ordered: c.expect.ordered });
    if (verdict.match) break;
  }
  return { ...base, ...extra, pass: verdict.match, outcome, reason: verdict.reason, ms: ms() };
}

/** Run every reference query: catches typos and shows how big each answer is. */
async function checkReferences(cases: EvalCase[], dbs: Partial<Record<EvalCase["db"], DbConnection>>) {
  let failed = 0;
  for (const c of cases) {
    if (!("sql" in c.expect)) continue;
    try {
      const { rows } = await dbs[c.db]!.query([c.expect.sql].flat()[0]);
      const preview = JSON.stringify(rows.slice(0, 3));
      console.log(`ok   ${c.id.padEnd(4)} ${String(rows.length).padStart(4)} rows  ${preview.slice(0, 110)}`);
      if (rows.length === 0) console.log("     ⚠ empty result: a wrong answer that also returns nothing would pass");
    } catch (error) {
      failed++;
      console.log(`FAIL ${c.id} ${(error as Error).message}`);
    }
  }
  if (failed) process.exitCode = 1;
}

function writeReports(results: CaseResult[]) {
  const dir = __dirname;
  mkdirSync(dir, { recursive: true });
  const passed = results.filter((r) => r.pass).length;
  const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

  const categories = [...new Set(results.map((r) => r.category))];
  const rows = categories.map((cat) => {
    const inCat = results.filter((r) => r.category === cat);
    const ok = inCat.filter((r) => r.pass).length;
    return `| ${cat} | ${ok}/${inCat.length} | ${pct(ok, inCat.length)} |`;
  });
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const median = ms[Math.floor(ms.length / 2)] ?? 0;
  const retried = results.filter((r) => (r.attempts ?? 1) > 1).length;
  const models = [...new Set(results.map((r) => r.model).filter(Boolean))].join(", ");
  const failures = results
    .filter((r) => !r.pass)
    .map((r) => `- **${r.id}** ${r.question}\n  ${r.outcome}${r.reason ? `: ${r.reason}` : ""}`)
    .join("\n");

  const md = `# Benchmark results

Run on ${new Date().toISOString().slice(0, 10)} · ${results.length} questions · models: ${models || "—"}

**Accuracy: ${passed}/${results.length} (${pct(passed, results.length)})**

| Category | Passed | Accuracy |
|---|---|---|
${rows.join("\n")}

- Median time per question (AI + database): ${(median / 1000).toFixed(1)} s
- Needed the retry with error feedback: ${retried}
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See \`eval/cases.ts\` and \`eval/compare.ts\`.

## Failures

${failures || "None."}
`;
  writeFileSync(join(dir, "RESULTS.md"), md);
  writeFileSync(join(dir, "results.json"), JSON.stringify(results, null, 2) + "\n");
  console.log(`\nAccuracy: ${passed}/${results.length} (${pct(passed, results.length)}) → eval/RESULTS.md`);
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
