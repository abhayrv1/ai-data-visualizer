/*
 * Shapes of the server's JSON responses (server/src/services/queryService.ts and
 * controllers/queryController.ts). Kept by hand in sync with the server; small
 * enough that a shared package would be more machinery than it saves.
 */

export type ColumnCategory = 'number' | 'text' | 'datetime' | 'boolean' | 'other'
export type Aggregate = 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max'
export type DateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year'

/** Describes one column of the result rows (from the compiler). */
export interface OutputColumn {
  name: string
  category: ColumnCategory
  sourceTable: string
  sourceColumn: string
  aggregate?: Aggregate
  bucket?: DateBucket
  /** Result of a calculation (quantity × price, a ratio...); its name describes it. */
  calculated?: boolean
  /** Calculated once per table row, not from aggregated groups. */
  perRow?: boolean
  unit?: 'percent' | 'days'
  /** "share" = percent of total; the others belong to a period comparison. */
  role?: 'share' | 'previous' | 'change' | 'change_pct'
  /** Period this number is for, e.g. "2023", "previous month", "a year earlier". */
  period?: string
}

export interface IntentIssue {
  path: (string | number)[]
  message: string
}

export interface AttemptLog {
  attempt: number
  model: string
  ok: boolean
  issues?: IntentIssue[]
}

export type Row = Record<string, unknown>

/** 200 response of POST /api/query */
export interface QueryResult {
  question: string
  llm: { model: string; attempts: AttemptLog[] }
  intent: unknown
  sql: { text: string; values: unknown[] }
  columns: OutputColumn[]
  rows: Row[]
  rowCount: number
  limitReached: boolean
  warnings: string[]
  durationMs: number
  /** Fetch the answer in words with this (GET /api/query/answer/:id). */
  answerId?: string
}

// ---------- analyst agent (POST /api/analyze) ----------

/** One question the agent asked the database. */
export type AnalysisStep =
  | { question: string; ok: true; result: QueryResult }
  | { question: string; ok: false; reason: string }

export interface AnalysisReport {
  headline: string
  /** `step`: which query the numbers come from (1 = first). */
  findings: { text: string; step: number }[]
  /** The text under each chart. */
  explanations: { text: string; step: number }[]
}

/** One line of the response stream. */
export type AnalysisEvent =
  | { type: 'plan'; questions: string[] }
  | { type: 'step'; step: AnalysisStep }
  | { type: 'explaining' }
  | { type: 'report'; report: AnalysisReport }
  | ({ type: 'error' } & ApiErrorBody)

// ---------- database connections ----------

/** What the server shows about a connection (never the password). */
export interface PublicConnection {
  id: string
  kind: 'demo' | 'user'
  /** "user@host:port/database" or "Sample database (Pagila)" */
  label: string
  database: string
  schemaName: string
}

export type SslMode = 'auto' | 'disable' | 'require' | 'verify-full'

/** Body of POST /api/connections(/test): form fields or a connection string. */
export type ConnectionInput =
  | { host: string; port: number; database: string; user: string; password: string; ssl: SslMode; schema: string }
  | { connectionString: string; ssl: SslMode; schema: string }

export interface ConnectionSummary {
  database: string
  user: string
  host: string
  port: number
  schemaName: string
  serverVersion: string
  tableCount: number
  viewCount: number
  relationshipCount: number
  warnings: string[]
}

// ---------- schema (subset the client uses) ----------

export interface SchemaColumn {
  name: string
  category: ColumnCategory
  isPrimaryKey: boolean
}

export interface SchemaTable {
  name: string
  kind: 'table' | 'view' | 'materialized_view'
  estimatedRows: number
  columns: SchemaColumn[]
}

export interface DatabaseSchema {
  schemaName: string
  tables: Record<string, SchemaTable>
  relationships: { fromTable: string; toTable: string }[]
}

/** Error body (4xx/5xx) of POST /api/query */
/** The AI found the question ambiguous; each option is a complete question. */
export interface Clarification {
  question: string
  options: string[]
}

export interface ApiErrorBody {
  success: false
  code?: string
  message: string
  stage?: 'shape' | 'schema'
  issues?: IntentIssue[]
  clarification?: Clarification
}
