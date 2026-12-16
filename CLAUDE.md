# AI Data Visualizer — Project Context

## What this project is
A web app where a user connects their own PostgreSQL database and asks questions in plain English. The answer is shown as a chart or graph (inspired by datawrapper.de), and the visual can be downloaded as a PDF.

**Pipeline:**
1. User types a question in English (React UI).
2. Server sends the question + a compact description of the database schema to the LLM (Gemini via `@google/genai`).
3. LLM returns **JSON intent** (NOT SQL).
4. JSON is validated with **Zod** (shape) and against the introspected schema (tables/columns must exist).
5. A **custom SQL engine written by the user** compiles the JSON into **parameterized SQL** (`{ text, values }`).
6. Query runs on a **read-only** Postgres connection with timeout + row limit.
7. Client auto-selects a chart type from the result shape and renders it with Recharts.
8. User can export the chart (+ question, SQL, data table) as PDF.

This is a **resume project**. The key differentiator is the custom JSON → SQL compiler, so depth and correctness there matter most.

## Stack
- **Client:** React 19 + Vite + TypeScript, Recharts, axios, lucide-react (`/client`)
- **Server:** Express 5 + TypeScript (tsx in dev), pg, Zod 4, @google/genai, dotenv, cors (`/server`)
- **DB for development:** sample database (Pagila or Chinook) in local Postgres

## Folder layout (server/src)
- `index.ts` — app setup, health checks (`/api/health`, `/api/database/health`)
- `database/` — pg pool (`connection.ts`), schema introspection
- `query-engine/` — Zod intent schema, validator, SQL compiler, join-path finder
- `ai/` — prompt building, schema-to-text, LLM call, retry on validation failure
- `services/` — orchestration (question → LLM → validate → compile → execute)
- `controllers/`, `routes/` — HTTP layer (`POST /api/query`, `GET /api/schema`, connections)
- `middleware/` — error handling, request validation

## Roadmap
- [x] **Phase 0 – Foundation:**
  - [x] `database/connection.ts` (pg Pool, fail-fast on missing `DATABASE_URL`, pool error handler)
  - [x] `.env` / `.env.*` in `server/.gitignore`
  - [x] Local Postgres 19 running, database `ai_visualizer` reachable (`/api/database/health`)
  - [x] Load sample DB (Pagila) into `ai_visualizer` — 15 tables (payment partitioned by month), 8 views, 36 FKs. Omitted: `film_embedding` (needs pgvector, not installed) and Pagila's `GRANT ALL ON SCHEMA public TO PUBLIC`
  - [x] Read-only role `ai_readonly` created (`server/db/setup/readonly-role.sql`): SELECT-only grants, `default_transaction_read_only=on`, `statement_timeout=5s`. `.env`: `DATABASE_URL` → `ai_readonly`, superuser URL kept as `DATABASE_ADMIN_URL` (setup scripts only, never used by the app)
  - [x] `connection.ts`: `statement_timeout` 5s + `query_timeout` 6s, `application_name`, `assertReadOnlyConnection()` (server refuses to start as superuser / non-read-only role), idempotent `closePool()`; `index.ts` graceful SIGINT/SIGTERM shutdown
  - [x] `git init` (branch `main`, root `.gitignore`), pushed to github.com/abhayrv1/ai-data-visualizer (public; formerly ar2727065-bit)
- [x] **Phase 1 – Schema introspection:**
  - Reads **`pg_catalog`, not `information_schema`** — information_schema hides PK/FK constraints from a SELECT-only role (it returned 0). Visibility = `has_table_privilege` / `has_column_privilege(..., 'SELECT')`.
  - `database/schema-types.ts` — `DatabaseSchema { schemaName, introspectedAt, tables: Record<name, TableInfo>, relationships[] }`; columns carry `dataType`, `category` (number/text/datetime/boolean/other), `nullable`, `isPrimaryKey`, `enumValues`.
  - `database/introspect.ts` — `readCatalog()` (3 parameterized catalog queries) + pure `buildSchema()` (testable). Partitions hidden; partition PKs/FKs rolled up to parent via `pg_partition_root()` and de-duplicated (Pagila: 36 raw FKs → 21 relationships). `::text[]` casts because node-pg can't parse `name[]`.
  - `database/schema-cache.ts` — caches the introspection *promise* (one query for concurrent callers), clears on failure; warmed at startup.
  - `GET /api/schema` (`?refresh=1` to re-introspect) via `routes/schemaRoutes.ts` + `controllers/schemaController.ts`.
  - Pagila result: 23 relations (15 tables, 7 views, 1 materialized view), 135 columns, 21 relationships.
  - Note: Pagila exposes `staff.password` / `staff.picture`; hide sensitive columns with column-level REVOKE on `ai_readonly` (introspection respects it).
- [x] **Phase 2 – Intent JSON design:**
  - `query-engine/schema.ts` — `QueryIntent = { table, select[{column|"*", aggregate?, bucket?, alias?}], filters[], groupBy[{column, bucket?}], orderBy[{field, direction}], limit? }`. Single table, filters ANDed, no HAVING.
  - Changed from the original sketch: date bucketing is **per item** (`bucket` on select/groupBy) instead of a top-level `dateBucket` — explicit, and allows a raw date and a bucketed date in one query. `orderBy` uses `field` = output name (alias or column).
  - Aggregates: count, count_distinct, sum, avg, min, max. Ops: eq, neq, gt, gte, lt, lte, is_null, is_not_null. Buckets: day/week/month/quarter/year. `MAX_LIMIT` 1000.
  - All objects are `strictObject` (unknown keys like `joins`/`sql` rejected). Table/column names: any string ≤63 chars (whitelisted in Phase 3); aliases: `^[A-Za-z_][A-Za-z0-9_]*$` (can't be whitelisted).
  - `superRefine` rules: `*` only with count; no bucket on aggregates; with aggregates every plain select item must be in groupBy with the same bucket; unique output names (`outputName()` — compiler must use the same naming rule).
  - `query-engine/examples.ts` — 10 Pagila question → intent pairs (checked against live schema) + 12 invalid intents. `schema.test.ts` — 33 Vitest tests (`npm test`), incl. `z.toJSONSchema` export for Gemini.
- [x] **Phase 3 – SQL engine:**
  - `query-engine/validator.ts` — `validateIntent(intent, schema)` returns ALL issues: table/columns must exist (`Object.hasOwn`, case-sensitive) with "Did you mean" (Levenshtein); bucket only on datetime; sum/avg only number; min/max number/text/datetime; no group by `other`; filter values must fit column (number/boolean/ISO date/enum value list); boolean only eq/neq; `other` only null checks; orderBy must be an output name (or, non-aggregated, a table column).
  - `query-engine/quote.ts` — `quoteIdent` (double embedded `"`, reject NUL), `quoteQualified`.
  - `query-engine/compiler.ts` — `compileIntent()` → `{ text, values, columns, limit }`. Values (filters + LIMIT) only as `$n`; identifiers whitelisted + quoted; keywords only from fixed lookup tables. Every select item gets `AS "outputName"`. Buckets: `date_trunc('<unit>', col)::date` with the unit as a whitelisted literal (params would make SELECT/GROUP BY expressions differ). GROUP BY repeats the exact expression. `NULLS LAST` on every ORDER BY. LIMIT always present, default/cap 1000. `columns` metadata (name, category, source, aggregate, bucket) for chart selection.
  - `query-engine/errors.ts` — `IntentValidationError { stage: "shape" | "schema", issues[] }` (issues are LLM-retry friendly).
  - `services/queryService.ts` `runIntent()` (Zod → schema → compile → execute) + `POST /api/query/intent` (400 shape / 422 schema / 504 timeout / 500 generic, no DB internals leaked).
  - **Time & types fix (`connection.ts`):** every session `TimeZone=UTC` (server default was Asia/Calcutta → January bucket came out as `2021-12-31T18:30Z`); DATE and TIMESTAMP parsed as raw strings; INT8 → number when safe; NUMERIC → number (precision loss > ~15 digits, OK for charts). TIMESTAMPTZ stays a JS Date (exact instant).
  - Tests: 90 total — quote, validator, compiler (exact SQL), schema; `engine.integration.test.ts` runs all 10 examples on live Pagila (skipped without `DATABASE_URL`). Fixture: `query-engine/__fixtures__/pagila-schema.json`.
- [x] **Phase 4 – LLM integration:**
  - `ai/schemaToText.ts` — compact schema for the prompt (`## film (table, ~1,000 rows)` / `- rating: text, one of: G | PG | ...`), < 1/3 the size of the JSON.
  - `ai/prompt.ts` — system prompt: rules, intent format, schema, today's date, all 10 examples + 2 "unanswerable" examples. Question wrapped in `<<< >>>` delimiters. Retry message lists exact issues.
  - `ai/responseSchema.ts` — `LlmResponse = { intent } | { unanswerable: reason }` (exactly one). `llmResponseJsonSchema()` = `z.toJSONSchema` sanitized to Gemini's supported keywords (`const`→`enum`, drops pattern/length/default). `dropNulls` before Zod.
  - `ai/llmClient.ts` — `LlmClient` interface returning `{ text, model }` (fakeable in tests); `GeminiClient` (temperature 0, JSON mode + `responseJsonSchema`, 20s timeout) with a **model fallback chain**: on 429/500/502/503/504/network errors it tries the next model; 400/401/403/404 stop immediately. Default chain `gemini-3.5-flash-lite, gemini-3.1-flash-lite` (full Flash models were overloaded/timing out in live tests; `gemini-flash-latest` 404s, `gemini-2.5-flash` closed to new users). `GEMINI_MODEL` accepts a comma-separated chain; placeholder values treated as unset. Errors: `LlmNotConfiguredError` (503), `LlmRequestError` (502).
  - `ai/questionToIntent.ts` — JSON.parse → Zod → `validateIntent`; on failure send the model its answer + exact errors and retry once (`MAX_ATTEMPTS = 2`); `UnanswerableQuestionError` (422, no retry); still invalid → `IntentValidationError` (422).
  - `POST /api/query { question }` (3–500 chars) → `{ question, llm: { model, attempts }, intent, sql, columns, rows, rowCount, limitReached, durationMs }`. `POST /api/query/intent` unchanged.
  - Tests: 120 total; `questionToIntent.test.ts` uses a FakeLlm (retry, non-JSON, smuggled SQL, give-up, unanswerable, fences/nulls); `llmClient.test.ts` covers the fallback chain with a mocked SDK.
  - `server/.env.example` added.
  - **Live test (20 questions, default chain):** 17 answered correctly, 3 correctly declined (needs joins / prompt injection / off-topic), 0 failures, median ~1.5s, all first-attempt. Fallback exercised live (429 → second model).
  - Introspection now skips materialized views that were never refreshed (`relispopulated`); Pagila's `rental_by_category` was refreshed via the admin connection.
- [x] **Phase 5 – Joins & advanced:**
  - Intent: every column ref may carry `table` (default = base `table`). The LLM never writes join conditions. New `having[{field, op, value}]` (field = aggregate alias). New filter ops: `in`/`not_in` (list), `between` ([low, high], numbers only), `contains`/`starts_with`/`ends_with` (plain text). Zod: groupBy match includes table; having needs an aggregate; between low ≤ high.
  - `query-engine/join-planner.ts` — FK graph (edges both directions), **BFS** from the base table → shortest-path tree; union of target paths, parents joined before children, each table once, max 6 hops. Ties: conventional `<table>_id` FK first, then names (film→language uses `language_id`). Each step flags `fansOut` (PK→FK one-to-many, unless the FK is the FK table's whole PK).
  - Validator: cross-table lookup, reachability via planner, "exists in: …" hints (only joinable tables), per-op type rules (text search only on non-enum text, between only numbers — dates must use gte/lt, in checks each element, boolean/enum restrictions), having value types.
  - Compiler: `FROM "public"."base" AS "base" JOIN … ON` from FK columns (INNER JOIN), columns qualified only when joined; `= ANY($n)` / `<> ALL($n)` (one array param), `BETWEEN $a AND $b`, `ILIKE $n ESCAPE '\'` with `escapeLike`; HAVING repeats the aggregate expression (aliases not allowed there). Output columns carry `sourceTable`.
  - **Fan-out warnings** (`warnings[]` in results): Pagila films have up to 3 categories, so revenue per category sums to more than total revenue. Grouping by the "many" side → "counted in more than one group"; filter-only → "totals can be too high". count_distinct/min/max immune. Future: compile filter-only tables as EXISTS semi-joins.
  - Introspection: FKs copied from partitions get Postgres-style names (`payment_customer_id_fkey`).
  - AI: schema text adds a "Relationships" section; prompt documents table refs, automatic joins, new ops, having; 8 new examples (18 total); unanswerable example is now anti-join. Gemini schema: dropped min/maxItems/minimum/maximum (they caused 400 "too many states"); if Gemini still rejects a schema, retry the same model in plain JSON mode.
  - Tests: 186 (join planner, joins/IN/BETWEEN/ILIKE/HAVING/fan-out, integration on live Pagila incl. 18 examples). Live Gemini: 16 new join/advanced questions → 14 correct first try, 2 correctly declined (anti-join, intersection).
- [x] **Phase 6 – Frontend** (`/client`, Datawrapper-style; design approved by user, built by Claude):
  - Layout: sidebar (New question, history, DB status) + centered main column. Plain CSS with tokens in `index.css` (light + dark via `prefers-color-scheme`, one blue accent, `--chart-1..8` palette). ≤820px: sidebar becomes a drawer (menu button, backdrop, Escape).
  - `api/client.ts` — axios at `/api` (Vite proxies to :5000); `askQuestion` never throws → `{ ok, result } | { ok: false, error: AppError{kind} }`; `api/types.ts` mirrors server responses by hand.
  - `hooks/useAskQuestion` — one question at a time, aborts the in-flight request (last question wins); `show()` for cached results.
  - `charts/selectChart.ts` — auto-selection from column metadata: date + numbers → line; ≤6 non-negative count/sum slices → pie (never when the server warns groups overlap); category + numbers ≤50 rows → bar; two numbers, no category → scatter; 1 row → big number; else table. Aggregates are measures, grouped numbers / `*_id` are labels, readable names beat ids. Returns `available` types for the override + a one-line `reason`. 19 Vitest tests.
  - `charts/ChartView.tsx` (Recharts, lazy-loaded: initial JS 806 kB → 312 kB) — horizontal bars for categories, columns for ordered axes, straight lines, donut + legend with shares, scatter, big numbers. `charts/format.ts` — compact/full numbers, calendar-safe date labels per bucket (parsed from the string, no TZ shift), `describeMeasure` ("Total amount").
  - Components: `QuestionBox` (auto-grow, Enter/Shift+Enter, inline hint), `ExampleQuestions`, `LoadingSteps` (time-paced pipeline steps; server has no progress events), `ResultCard` (title = question, subtitle = what's measured, `ChartTypeSwitcher` with "Auto", notices for fan-out warnings and row limit, Data/SQL panels, source footer), `DataTable` (sortable, sticky header), `SqlView` (highlighted SQL, `$n` params, intent JSON, copy), `ErrorCard` (title/body/tips/retry per error kind, issues in Details), `HistoryList` + `useHistory` (localStorage, questions + summaries only, guarded; session results cached in memory so reopening doesn't call the AI).
  - Verified in the browser (desktop + 375px, light + dark): line, pie, bar, unanswerable, fan-out warning, SQL panel, history cache (no extra request), drawer.
  - `.claude/launch.json` — `api` and `web` dev servers.
- [x] **Phase 7 – User DB connections** (built by Claude at the user's request):
  - **Read-only execution for every database** (`database/readOnly.ts` `readOnlyRunner`): each query = `BEGIN READ ONLY; SET LOCAL statement_timeout = 5000; SET LOCAL TimeZone = 'UTC'` → query → COMMIT (ROLLBACK on error; broken sockets not reused). Refuses UPDATE/DELETE/CREATE/DROP even for a superuser (integration-tested with the admin URL, code 25006). `SET LOCAL` = no startup params, so it works behind PgBouncer/Neon poolers and settings never leak to other clients. Introspection also runs through it (`readCatalog(query, schema)`).
  - **Registry** (`database/registry.ts`): `DbConnection { id, kind: demo|user, label, info, query, getSchema, close }`. Demo = existing pool (`DATABASE_URL`). User connections: own `pg.Pool` (max 3, 5s connect timeout, no startup params), own schema cache (`createSchemaCache`, can start from the schema read during the connect test). **Credentials session-only** (memory only, never on disk/logs/responses) — chosen over AES-GCM at rest: no key management; trade-off = reconnect after restart. Id = 144 random bits (base64url) acting as the access token (no user accounts yet), never listed. Idle eviction after 2 h, max 20 user connections, closed on shutdown.
  - **Selecting a database**: `X-Connection-Id` header (`middleware/resolveConnection.ts`; header, not URL, keeps ids out of logs/history), none = demo, unknown → 404 `connection_not_found`. Applied to `/api/schema` and `/api/query`.
  - **Connection API** (`routes/connectionRoutes.ts`): `POST /api/connections/test` (check, keep nothing), `POST /api/connections` (201 `{ connection: {id,kind,label,database,schemaName}, summary }`), `GET|DELETE /api/connections/current`. Per-IP rate limit 15/5 min on test/connect (`middleware/rateLimit.ts`, in-memory fixed window; multi-instance would need Redis).
  - `connections/connectionInput.ts` — Zod: form fields or connection string (pg-connection-string, percent-decoding, `sslmode` mapped); SSL `auto|disable|require|verify-full` (auto = off for localhost, require elsewhere; require = encrypt without verifying, like libpq); schema (default public); field-specific messages ("host is required").
  - `connections/hostGuard.ts` — **SSRF guard**: resolves the host and checks every address; link-local (169.254.169.254 metadata) and reserved always blocked; private/loopback/CGNAT/IPv6 ULA blocked when `NODE_ENV=production` unless `ALLOW_PRIVATE_DB_HOSTS=true`; IPv4-mapped IPv6 handled.
  - `services/connectionService.ts` — open → probe (PG ≥ 12 for `pg_partition_root`, schema exists, superuser / any INSERT-UPDATE-DELETE privilege → warning "a dedicated read-only login is safer") → introspect → summary `{database, user, host, port, schemaName, serverVersion, tableCount, viewCount, relationshipCount, warnings}`. `connections/connectErrors.ts` maps ECONNREFUSED/ENOTFOUND/timeouts/28P01/28000/3D000/SSL to readable messages without echoing server details (no pg_hba lines).
  - **Large schemas** (`ai/selectTables.ts`): > 30 tables → score tables by question-word overlap (name ×5, partial name ×2, columns ≤3, simple stemming), keep top 8 + FK neighbours, max 15; no match → largest tables. Prompt says "Showing N of M tables". Validation and join planning still use the full schema.
  - **Prompt fix for other databases**: examples are labelled as coming from a different (film) database, rule 14 "refuse questions about data this database doesn't contain", plus an "albums" refusal example — before, "Which films are rated PG?" on the bookstore returned romance books.
  - `limitReached` only when the default 1,000-row cap cut the result (a "top 10" or `limit: 1` is the answer).
  - **Bookstore demo DB** (`db/setup/bookstore-demo.sql`): authors, books (genre enum), customers, orders, order_items; seeded random data (`setseed`), read-only `bookstore_reader`; URL in `.env` as `BOOKSTORE_DATABASE_URL` (integration tests skip without it).
  - **Client**: `useConnections` (saved `{id,label}` list + active id in localStorage, never credentials; on load drops ids the server no longer has and tells the user), axios interceptor adds `X-Connection-Id`; `ConnectionPicker` (switch, disconnect, "Connect a database"); `ConnectDialog` (details or connection string, SSL, schema, Test connection summary + warnings, readable errors, password cleared after connect); ask state, draft and status are **derived per connection** (no reset effects; switching never shows another DB's answer; in-flight request aborted); result cache keyed by connection + question; history per database keyed by label (survives reconnect, 30 each); `suggestQuestions(schema)` builds starter questions (per month / per FK parent / per status-like column / average measure) and the placeholder for user databases.
  - Tests: server 259 (input parsing, SSRF classification, error mapping, rate limiter, read-only runner vs superuser, real connections incl. wrong password/db/schema/port, bookstore joins); client 32.
  - **Known limitation**: no arithmetic in intents, so "revenue" on order lines is `sum(unit_price)` (ignores quantity). Candidate for a computed-measure feature.
- [x] **Phase 8 – PDF export** (built by Claude at the user's request; all in the browser, `client/src/lib/pdf/`):
  - **Choice: vector PDF with jsPDF + svg2pdf.js + jspdf-autotable**, instead of the two options listed earlier. html2canvas = a screenshot (blurry when zoomed, text not selectable, dark mode would be captured). Puppeteer = a headless Chrome on the server (~300 MB, slow cold starts, hard on Render/Railway free tiers, and the data would round-trip to the server). Recharts already draws SVG, so the chart goes into the PDF as vectors: sharp at any zoom, real text, files of 5–10 kB.
  - `chartSvg.ts` `renderChartSvg()` — draws `ChartView` once more **off-screen at a fixed 720 px** (same PDF from phone or laptop) with `forExport` (no animation → bars aren't half-grown in the copy, no tooltips), clones the plot SVG and swaps `var(--chart-1)` etc. for fixed light `PRINT_COLORS` (the PDF has no stylesheet; paper is white even in dark mode).
  - `buildReport.ts` — A4 layout in points: header (app, generated time) · question · subtitle · notices (fan-out warning, row limit) · chart (scaled to page width, very tall bar charts shrink to one page; donut gets its legend drawn beside it; multi-series gets a legend; single row → big numbers sized to fit) · data table (autotable: all rows, header repeated on every page, numbers right-aligned, zebra rows) · SQL in Courier + parameters listed separately · footer on every page (source tables, database label, model, "Page x of y"). The chart is passed in as a `ChartGraphic { width, height, draw() }`, so the layout has no DOM code and is tested in Node.
  - `reportContent.ts` — pure helpers: file name (`question-slug-YYYY-MM-DD.pdf`), formatted table cells (same `formatValue` as the app), `$n = value` parameter text, `pdfSafe()` (built-in PDF fonts only cover Windows-1252: keep those chars, `ő → o`, otherwise `?`; a Unicode font would add ~300 kB+).
  - `exportPdf.ts` + **PDF button** on the result card: exports the chart type currently shown (user's override included); lazy `import()` so jsPDF (523 kB chunk) loads on first click only — initial JS unchanged (~329 kB); "Preparing…" state; error notice if it fails. Subtitle/source/limit text moved to `lib/resultText.ts` so card and PDF say the same thing.
  - Tests: client 48 (file names, params, table cells, character fallback; real PDFs built in Node for bar/pie/table/number, chart scaling without distortion, tall-chart fit, 1,000-row pagination, missing chart). Verified in the browser: line, bar (with fan-out warning), donut, big numbers, 966-row table (26 pages), and the real button in dark mode → light PDF.
  - Known limitation: non-Latin text (e.g. Chinese names) prints as `?` until a Unicode font is embedded.
- [ ] **Phase 9 – Eval & polish:** 50–100 question benchmark with expected results + accuracy script, clarification responses for ambiguous questions, README with architecture diagram + demo GIF + accuracy number, deploy (Vercel / Render or Railway / Neon).

**Current phase:** Phase 9

## Rules for Claude (important)
1. **Do not edit, create, or delete files unless I explicitly ask.** Default to explaining, reviewing, and guiding.
2. **I decide per task what I write by hand.** When I say I'll write something myself, only review my code, explain concepts, point out bugs, and give hints or pseudocode — do NOT write that implementation. If it's unclear whether a piece is mine to write (especially core logic: SQL engine, intent schema, introspection, LLM pipeline, join BFS, chart selection, eval), ask before writing it.
3. Anything I ask Claude to build, Claude may write — but still only when asked.
4. **Security non-negotiables:** never interpolate values into SQL strings; identifiers only via whitelist + quoting; read-only DB role; enforce LIMIT and statement timeout; never expose credentials or `.env` contents.
5. The LLM must never produce raw SQL — only intent JSON validated by Zod.
6. Keep explanations concise and teach the "why" — I want to be able to explain every design decision in interviews.
