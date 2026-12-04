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
- [ ] **Phase 0 – Foundation:**
  - [x] `database/connection.ts` (pg Pool, fail-fast on missing `DATABASE_URL`, pool error handler)
  - [x] `.env` / `.env.*` in `server/.gitignore`
  - [x] Local Postgres 19 running, database `ai_visualizer` reachable (`/api/database/health`)
  - [x] Load sample DB (Pagila) into `ai_visualizer` — 15 tables (payment partitioned by month), 8 views, 36 FKs. Omitted: `film_embedding` (needs pgvector, not installed) and Pagila's `GRANT ALL ON SCHEMA public TO PUBLIC`
  - [x] Read-only role `ai_readonly` created (`server/db/setup/readonly-role.sql`): SELECT-only grants, `default_transaction_read_only=on`, `statement_timeout=5s`. `.env`: `DATABASE_URL` → `ai_readonly`, superuser URL kept as `DATABASE_ADMIN_URL` (setup scripts only, never used by the app)
  - [x] `connection.ts`: `statement_timeout` 5s + `query_timeout` 6s, `application_name`, `assertReadOnlyConnection()` (server refuses to start as superuser / non-read-only role), idempotent `closePool()`; `index.ts` graceful SIGINT/SIGTERM shutdown
  - [x] `git init` (branch `main`, root `.gitignore`; no commits yet)
- [x] **Phase 0 complete**
- [ ] **Phase 1 – Schema introspection:** columns/types from `information_schema.columns`; PKs/FKs from `table_constraints` + `key_column_usage`; build a schema object; `GET /api/schema`.
- [ ] **Phase 2 – Intent JSON design:** Zod schema in `query-engine/schema.ts`. Start with `{ table, select[{column, aggregate?, alias?}], filters[{column, op, value}], groupBy[], orderBy[{column, direction}], limit, dateBucket? }`. Write 10 example question → JSON pairs as test cases. No joins yet.
- [ ] **Phase 3 – SQL engine:** validate identifiers against schema, whitelist + quote identifiers, build clauses, values as `$1..$n` only, enforce max LIMIT (e.g. 1000) and `statement_timeout`. Unit tests with Vitest.
- [ ] **Phase 4 – LLM integration:** schema-to-compact-text, prompt with format + few-shot examples, Gemini structured output, `safeParse` + one retry feeding errors back, `POST /api/query` returns `{ intent, sql, rows, columns }`.
- [ ] **Phase 5 – Joins & advanced:** FK graph + BFS for join paths, cross-table columns, `date_trunc` bucketing, HAVING, IN / BETWEEN / ILIKE.
- [ ] **Phase 6 – Frontend:** question box, results area, "show SQL" toggle, chart auto-selection (time+number → line, category+number → bar, few categories → pie, number+number → scatter, else table) with user override, loading/error states, history.
- [ ] **Phase 7 – User DB connections:** connection form + test, pool per connection, cached schema per DB, encrypted credentials (AES-GCM) or session-only, never returned to client; relevant-table selection for large schemas.
- [ ] **Phase 8 – PDF export:** html2canvas + jsPDF (simple) or Puppeteer server-side (better quality). Include question, chart, SQL, data table.
- [ ] **Phase 9 – Eval & polish:** 50–100 question benchmark with expected results + accuracy script, clarification responses for ambiguous questions, README with architecture diagram + demo GIF + accuracy number, deploy (Vercel / Render or Railway / Neon).

**Current phase:** Phase 1

## Rules for Claude (important)
1. **Do not edit, create, or delete files unless I explicitly ask.** Default to explaining, reviewing, and guiding.
2. **I decide per task what I write by hand.** When I say I'll write something myself, only review my code, explain concepts, point out bugs, and give hints or pseudocode — do NOT write that implementation. If it's unclear whether a piece is mine to write (especially core logic: SQL engine, intent schema, introspection, LLM pipeline, join BFS, chart selection, eval), ask before writing it.
3. Anything I ask Claude to build, Claude may write — but still only when asked.
4. **Security non-negotiables:** never interpolate values into SQL strings; identifiers only via whitelist + quoting; read-only DB role; enforce LIMIT and statement timeout; never expose credentials or `.env` contents.
5. The LLM must never produce raw SQL — only intent JSON validated by Zod.
6. Keep explanations concise and teach the "why" — I want to be able to explain every design decision in interviews.
