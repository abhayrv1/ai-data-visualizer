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
}

/** Error body (4xx/5xx) of POST /api/query */
export interface ApiErrorBody {
  success: false
  code?: string
  message: string
  stage?: 'shape' | 'schema'
  issues?: IntentIssue[]
}
