# AI Data Visualizer

Ask a PostgreSQL database a question in plain English and get a chart back, a Datawrapper-style chart you can download as a PDF.

**[Try it live](https://ai-data-visualizer.vercel.app)** with a sample film-rental database, or connect your own PostgreSQL. (Free hosting: after a quiet period the first request can take up to a minute.)

![Demo: a question becomes a line chart, then a donut chart with its SQL, then a clarifying question](docs/images/demo.gif)

**94.5% execution accuracy (103 of 109 held-out questions) on the benchmark in [`server/eval`](server/eval/RESULTS.md).**

The AI never writes SQL. Gemini turns the question into a small JSON "query intent". The server then validates it against the real schema, and a hand-written compiler turns it into parameterized SQL that runs in a read-only transaction. An answer is either correct or refused, never an injected query.

## How a question becomes a chart

```mermaid
flowchart LR
    Q["Question<br/>(English)"] --> P["Prompt<br/>schema + rules + examples"]
    P --> G["Gemini<br/>intent JSON + joins list<br/>(never SQL)"]
    G --> V{"Validate<br/>Zod: shape<br/>schema: tables, columns, types<br/>join path: each step<br/>is a real foreign key"}
    V -- "invalid: send exact errors, retry once" --> G
    V -- "unanswerable / ambiguous" --> U["Refusal or<br/>clarifying question"]
    V -- valid intent --> C["SQL compiler<br/>JOIN ON from foreign keys<br/>quoted names · $1 parameters"]
    C --> R[("PostgreSQL<br/>BEGIN READ ONLY<br/>5 s timeout · row cap")]
    R --> S["Chart selection<br/>from column types"]
    S --> O["Recharts<br/>+ vector PDF"]
```

1. **Schema introspection** reads `pg_catalog` once per database: tables, columns, types, enum values, primary and foreign keys, and partitions rolled up to their parent table. Large schemas send only the tables related to the question.
2. **The LLM returns intent JSON, not SQL.** It looks like `{ table, joins, select[{column, aggregate, bucket}], calculations, filters, related, comparePeriods, growth, groupBy, having, orderBy, limit }`, and Gemini's structured output constrains it to that shape. The model can also answer `unanswerable` or `clarify`.
3. **Validation**: Zod checks the shape, then a validator checks the meaning. Every table and column must exist, types must fit the operation (no `sum` of text, no date buckets on numbers), and filter values must fit the column. If anything fails, the exact errors ("column `titel` does not exist, did you mean `title`?") go back to the model for **one** retry.
4. **The join path check** (part of validation): the AI lists the tables to join, in order (`"joins": ["rental", "inventory", "film"]`), but never a join condition. Each listed table must have a real foreign key to a table already in the query, and the `ON` condition is built from that key. A skipped step ("payment → film") is rejected with the tables it *could* connect to, which feeds the retry. It also warns about fan-out: when one film has 3 categories, its revenue is counted in 3 groups.
5. **The compiler** writes values only as `$n` parameters. Identifiers come only from the introspected schema and are always quoted, and keywords come from fixed lookup tables. Every query has a `LIMIT`. Three building blocks go beyond plain grouping:
   - **Calculations** are flat, named steps such as `{ "alias": "revenue", "op": "multiply", "left": {"column": "quantity"}, "right": {"column": "unit_price"}, "aggregate": "sum" }`. Later steps can use earlier ones (average order value = revenue ÷ orders). The compiler takes care of integer division and division by zero.
   - **Related rows** ("customers who never rented", "ordered in 2024 but not in 2025") become `NOT EXISTS` / `EXISTS` along checked foreign keys.
   - **Period comparisons** put two date ranges side by side in one pass (`FILTER`), or compare each month with the previous one or the year before (a window with an interval range, so a missing month gives "no value" instead of the wrong month).
6. **Execution** wraps every query in `BEGIN READ ONLY` with `SET LOCAL statement_timeout`, so even a superuser login cannot write. That holds for user-connected databases too.
7. **The client picks a chart** from the result's column metadata: date + number → line, a few shares → donut, category + number → bar, two numbers → scatter, one row → big number. The user can switch types, see the data and SQL, and export a PDF.

## The analyst agent (LangGraph)

"Why did revenue drop in September 2024?" needs more than one query. The user doesn't have to know that: the model's first answer is either a query intent or "analyze", so **choosing the path costs simple questions no extra AI call**. On a separate test set ([`eval/ROUTING.md`](server/eval/ROUTING.md)) it chose correctly for 30 of 30 questions, including near misses like "How did revenue change from 2023 to 2024?" (one query). If it stays with one query, "Analyze deeper" is one click away.

Deeper questions go to an agent, built as a [LangGraph](https://github.com/langchain-ai/langgraphjs) graph:

![An analysis: the answer with its findings, then the charts](docs/images/analysis.png)

```mermaid
flowchart LR
    S(["Question"]) --> PL["plan<br/>(AI)"]
    PL --> QU["query<br/>(tool: the pipeline above)"]
    QU -- "more planned" --> QU
    QU --> RE["review<br/>(AI: enough?)"]
    RE -- "ask more, 5 queries at most" --> QU
    RE --> EX["explain<br/>(AI)"]
    EX --> CH{"check numbers<br/>(plain code)"}
    CH -- "invented number: fix once" --> EX
    CH --> D(["Findings + charts + PDF"])
```

- **One tool: the safe pipeline above.** The agent asks questions in plain English. It never sees or writes SQL, so it has exactly the same limits as a user.
- **It reacts to what it finds.** After the planned queries it can ask up to two more at a time, and a query that fails is information too, not a crash.
- **Code does the arithmetic.** Totals, extremes and changes are calculated in code. The AI only describes them.
- **Every number is checked.** Plain code looks up each number of the explanation in the query results. An invented one goes back for one correction, and after that the sentence is dropped. This catches wrong numbers, not wrong reasoning, so the agent is told to report findings and not give advice.
- **Live progress** is streamed as JSON lines, and Stop ends the run on the server too.

## Accuracy benchmark

`npm run eval` (in `server/`) sends **109 held-out questions** through the full pipeline and compares the **result rows** with hand-checked reference SQL. This is execution accuracy, the metric of text-to-SQL benchmarks like Spider. Column names, column order and extra columns don't matter; numbers do.

| Category | Questions | Passed |
|---|---|---|
| Simple (one table) | 15 | 15 |
| Dates (buckets, ranges) | 10 | 10 |
| Joins (up to 5 tables) | 15 | 15 |
| Filters (IN, BETWEEN, text search, nulls) | 10 | 9 |
| Ranking (top-N, HAVING) | 10 | 10 |
| Second database (bookstore) | 12 | 12 |
| Calculated values (ratios, shares, days between) | 8 | 7 |
| "Never" / "in both" questions | 8 | 8 |
| Period comparisons and growth | 7 | 5 |
| Must refuse | 9 | 7 |
| Must ask a clarifying question | 5 | 5 |
| **Total** | **109** | **103 (94.5%)** |

How the score got here:
- **Run 1: 81/86 (94.2%).** Of its five failures, one was my grader being too strict: it rejected a correct answer that used the `customer_list` view's full-name column. Another came from a missing prompt rule: asked for a ratio, the AI returned the parts instead of saying arithmetic isn't supported.
- **Run 2: 84/86 (97.7%)** after fixing those two. One earlier failure passed without a related change, so expect a point or two of variation between runs.
- **Run 3: 83/86 (96.5%)** after replacing the automatic join planner (a breadth-first search over foreign keys) with an AI-written join path that the server checks step by step. This keeps the code simpler. Joins stayed at 15/15. The one new failure returned customer ids without joining `customer` for their names.
- **Run 4: 100/109 (91.7%)**, a new and harder test: calculations, "never" questions and period comparisons were added, with 25 new questions. The worst failure was a revenue computed as `sum(quantity) × sum(price)`: plausible and wrong. The validator now rejects that.
- **Run 5: 103/109 (94.5%)** after fixing the causes found in run 4. Three of its six failures came from my side (a prompt example that listed customers by id only, and a misleading error message). They pass since the fix, but only in a partial recheck, so the published score stays at the last full run.
- **Run 6: 104/109 (95.4%)** with the analyst agent in place. New checks refuse maths on ids (the AI had counted rentals by adding up their ids).
- **Run 7: 103/109 (94.5%)** with automatic routing switched on, as in the app. None of the 109 single questions was sent to the agent by mistake.

The benchmark covers single questions; the agent has no scored test set yet. The failures in the latest run are real: a count per rating instead of one total, a list cut to 50 rows, two growth questions, and two questions that should have been refused (comparing with an average, top 3 per category). All runs are kept in [`server/eval/history`](server/eval/history).

The questions cover two databases (Pagila, a film-rental store, and a generated bookstore), joins up to 5 tables, date buckets and ranges, `IN` / `BETWEEN` / text search, `HAVING` and top-N. They also include questions the app must **refuse** (OR across columns, comparisons with an average, forecasts, off-topic, prompt injection, film questions asked of the bookstore) and ambiguous questions it must **ask about**. None of them appears in the prompt's examples. Full results are in [eval/RESULTS.md](server/eval/RESULTS.md).

## Security

| Risk | Defence |
|---|---|
| SQL injection | The LLM can't write SQL. Values are always `$n` parameters, and identifiers are whitelisted against the introspected schema and quoted. |
| Writes or DDL | Every query runs in `BEGIN READ ONLY`. The demo database also uses a SELECT-only role, and the server refuses to start with a role that can write. |
| Runaway queries | `statement_timeout` 5 s per transaction and a 1,000-row cap |
| Prompt injection | The question is passed as delimited data, and the output is schema-constrained JSON. The worst case is a wrong chart, never a destructive query. |
| SSRF via "Connect a database" | Every resolved address is checked. Cloud metadata and link-local addresses are always blocked, and private ranges are blocked in production. |
| Credential leaks | User database passwords live only in server memory. They are never logged, stored or sent back, and the browser only keeps a random connection id. |
| Abuse | Per-IP rate limit on connection attempts, and idle connections close after 2 hours |

## Features

- Plain-English questions over the sample database or **your own PostgreSQL** (connection form or connection string, SSL modes, schema choice, a test before connecting, warnings if the login can write)
- Automatic joins, date buckets (day to year), filters, `HAVING`, top-N, fan-out warnings
- **Calculated values** (quantity × price, ratios, percent of total, days between dates), **"never" questions**, and **period comparisons** (2025 vs 2024, month over month, same quarter last year) with change and change in %
- **Automatic routing**: the AI decides whether one query is enough or the agent is needed
- **Analyst agent** for "why" questions: plans its own queries, reacts to the results, and explains the findings and every chart
- **An answer in plain English** under every chart. It arrives a moment after the chart, and its numbers are checked like the agent's
- **Clarifying questions** for ambiguous asks ("most valuable customers": by money or by rentals?), shown as one-click options
- Auto-selected charts (line, bar, donut, scatter, big number, table) with manual override, data table and SQL view
- **PDF export** with the answer, vector charts, data tables and SQL, built in the browser. An analysis becomes one report: findings, explained charts, and the SQL at the end
- History per database, suggested questions generated from the schema, light and dark themes, mobile layout

<p>
  <img src="docs/images/sql-panel.png" width="49%" alt="Donut chart of films per rating with the generated SQL and its parameters">
  <img src="docs/images/bar-chart-dark.png" width="49%" alt="Bar chart of revenue per category in dark mode, with a fan-out warning">
</p>
<p>
  <img src="docs/images/clarify.png" width="49%" alt="Clarifying question with two suggested questions">
  <img src="docs/images/line-chart.png" width="49%" alt="Line chart of revenue per month">
</p>

## Tech stack

- **Client:** React 19, Vite, TypeScript, Recharts, jsPDF + svg2pdf.js, axios
- **Server:** Node, Express 5, TypeScript, `pg`, Zod 4, LangGraph.js, `@google/genai` (Gemini with a model fallback chain)
- **Tests:** Vitest. The server suite runs 377 tests, including integration tests on a live Postgres; the client suite runs 62.

## Run it locally

Requirements: Node 22+, PostgreSQL 14+, a Gemini API key (free at aistudio.google.com).

```powershell
# 1. Sample data: load Pagila (github.com/devrimgunduz/pagila) into a database "ai_visualizer",
#    then create the read-only role the app uses
psql -U postgres -d ai_visualizer -v ro_password='choose-one' -f server/db/setup/readonly-role.sql

# 2. API
cd server
copy .env.example .env      # fill in DATABASE_URL (ai_readonly) and GEMINI_API_KEY
npm install
npm run dev                 # http://localhost:5000

# 3. Web app (second terminal)
cd client
npm install
npm run dev                 # http://localhost:5173
```

Other commands, in `server/`: `npm test`, `npm run typecheck`, `npm run eval` (benchmark), `npm run eval:routing`, `npm run eval -- --reference` (check the reference SQL only). In `client/`: `npm test`, `npm run lint`, `npm run build`.

Deployment (Neon + Render + Vercel, all free tiers): see [docs/DEPLOY.md](docs/DEPLOY.md).

## Project structure

```
server/src/
  database/       pg pool, read-only runner, pg_catalog introspection, connection registry
  query-engine/   intent schema (Zod), validator, join path check, SQL compiler, quoting
  ai/             prompt, schema-to-text, Gemini client with fallback, retry loop, table selection
  connections/    connection input parsing, SSRF guard, friendly connection errors
  agent/          the analyst agent: graph, prompts, facts for the AI, number check
  services/ controllers/ routes/ middleware/
server/eval/      benchmark questions, result comparison, runner, RESULTS.md
client/src/
  charts/         chart selection, Recharts views, formatting
  components/     question box, result card, clarify card, connect dialog, sidebar...
  lib/pdf/        off-screen chart rendering and PDF layout
```

## Limitations

- No `OR` across different columns, comparisons with an average ("longer than the average film"), top N within each group, running totals or forecasts. The AI says so instead of guessing.
- PDFs use the built-in PDF fonts, so non-Latin text prints as `?`.
- Rate limits are in-memory (one server instance). Several instances would need Redis.
