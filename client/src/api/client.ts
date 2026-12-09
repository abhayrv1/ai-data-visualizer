import axios, { AxiosError } from 'axios'
import type { ApiErrorBody, IntentIssue, QueryResult } from './types'

/**
 * Same-origin "/api": in development Vite proxies it to Express (vite.config.ts),
 * in production the API is served behind the same domain or a rewrite.
 */
const http = axios.create({
  baseURL: '/api',
  // The server's own limits: LLM ~20s per model (+ fallback) and a 5s query.
  timeout: 60_000,
})

/** Everything that can go wrong, as one small set the UI knows how to show. */
export type AppErrorKind =
  | 'unanswerable' // the model said this question can't be answered here
  | 'invalid_intent' // the model's answer was still invalid after the retry
  | 'llm_not_configured' // no Gemini key on the server
  | 'llm_error' // Gemini failed (quota, overload...)
  | 'timeout' // the SQL query hit statement_timeout
  | 'query_failed' // database error
  | 'bad_request' // our request was malformed (e.g. question too short)
  | 'network' // server unreachable
  | 'cancelled' // the user asked something else before this finished
  | 'unknown'

export interface AppError {
  kind: AppErrorKind
  message: string
  status?: number
  issues?: IntentIssue[]
}

export type AskOutcome = { ok: true; result: QueryResult } | { ok: false; error: AppError }

const KNOWN_CODES = new Set<AppErrorKind>([
  'unanswerable',
  'invalid_intent',
  'llm_not_configured',
  'llm_error',
  'timeout',
  'query_failed',
])

/** Ask a question in English. Never throws: errors come back as `{ ok: false }`. */
export async function askQuestion(question: string, signal?: AbortSignal): Promise<AskOutcome> {
  try {
    const { data } = await http.post<QueryResult & { success: true }>('/query', { question }, { signal })
    return { ok: true, result: data }
  } catch (error) {
    return { ok: false, error: toAppError(error) }
  }
}

/** Is the API up and can it reach the database? */
export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const { data } = await http.get<{ success: boolean }>('/database/health', { signal, timeout: 5000 })
    return data.success === true
  } catch {
    return false
  }
}

function toAppError(error: unknown): AppError {
  if (axios.isCancel(error)) return { kind: 'cancelled', message: 'Cancelled' }

  if (error instanceof AxiosError) {
    const status = error.response?.status
    const body = error.response?.data as Partial<ApiErrorBody> | undefined

    if (!error.response) {
      return {
        kind: 'network',
        message: "Can't reach the server. Check that the API is running.",
      }
    }

    const code = body?.code as AppErrorKind | undefined
    const kind: AppErrorKind =
      code && KNOWN_CODES.has(code) ? code : status === 400 ? 'bad_request' : 'unknown'

    return {
      kind,
      status,
      message: body?.message ?? `Request failed (${status})`,
      issues: body?.issues,
    }
  }

  return { kind: 'unknown', message: 'Something went wrong' }
}
