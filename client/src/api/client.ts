import axios, { AxiosError } from 'axios'
import type {
  AnalysisEvent,
  ApiErrorBody,
  Clarification,
  ConnectionInput,
  ConnectionSummary,
  DatabaseSchema,
  IntentIssue,
  PublicConnection,
  QueryResult,
} from './types'

/**
 * Same-origin "/api": in development Vite proxies it to Express (vite.config.ts),
 * in production the API is served behind the same domain or a rewrite.
 */
const http = axios.create({
  baseURL: '/api',
  // The server's own limits: LLM ~20s per model (+ fallback) and a 5s query.
  timeout: 60_000,
})

export const DEMO_CONNECTION_ID = 'demo'

/*
 * Which database requests go to. Set by useConnections; sent as X-Connection-Id
 * on every request (none = the demo database).
 */
let activeConnectionId: string = DEMO_CONNECTION_ID

export function setActiveConnectionId(id: string) {
  activeConnectionId = id
}

http.interceptors.request.use((config) => {
  // A request may name its connection explicitly (checking a saved one).
  if (!config.headers.has('X-Connection-Id') && activeConnectionId !== DEMO_CONNECTION_ID) {
    config.headers.set('X-Connection-Id', activeConnectionId)
  }
  return config
})

/** Everything that can go wrong, as one small set the UI knows how to show. */
export type AppErrorKind =
  | 'unanswerable' // the model said this question can't be answered here
  | 'needs_analysis' // one query isn't enough: continue with the agent
  | 'needs_clarification' // ambiguous question: pick one of the suggested questions
  | 'invalid_intent' // the model's answer was still invalid after the retry
  | 'llm_not_configured' // no Gemini key on the server
  | 'llm_error' // Gemini failed (quota, overload...)
  | 'timeout' // the SQL query hit statement_timeout
  | 'query_failed' // database error
  | 'connection_not_found' // the database connection was closed (server restart, idle)
  | 'invalid_connection' // connection form input is wrong
  | 'connection_failed' // couldn't log in / reach the database
  | 'host_not_allowed' // SSRF guard refused the host
  | 'too_many_connections'
  | 'rate_limited'
  | 'bad_request' // our request was malformed (e.g. question too short)
  | 'network' // server unreachable
  | 'cancelled' // the user asked something else before this finished
  | 'unknown'

export interface AppError {
  kind: AppErrorKind
  message: string
  status?: number
  issues?: IntentIssue[]
  clarification?: Clarification
}

export type Outcome<T> = { ok: true; result: T } | { ok: false; error: AppError }
export type AskOutcome = Outcome<QueryResult>

const KNOWN_CODES = new Set<AppErrorKind>([
  'unanswerable',
  'needs_analysis',
  'needs_clarification',
  'invalid_intent',
  'llm_not_configured',
  'llm_error',
  'timeout',
  'query_failed',
  'connection_not_found',
  'invalid_connection',
  'connection_failed',
  'host_not_allowed',
  'too_many_connections',
  'rate_limited',
])

/** Wrap a request so it never throws: errors come back as `{ ok: false }`. */
async function attempt<T>(request: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, result: await request() }
  } catch (error) {
    return { ok: false, error: toAppError(error) }
  }
}

/** Ask a question in English about the active database. */
export function askQuestion(question: string, signal?: AbortSignal): Promise<AskOutcome> {
  return attempt(async () => (await http.post<QueryResult>('/query', { question }, { signal })).data)
}

/** The answer in words for a chart; null if nothing reliable could be written. */
export function fetchAnswerText(answerId: string, signal?: AbortSignal): Promise<Outcome<string | null>> {
  return attempt(async () => (await http.get<{ answer: string | null }>(`/query/answer/${answerId}`, { signal })).data.answer)
}

/**
 * Run the analyst agent. The server streams one JSON object per line while it works;
 * `onEvent` is called for each. Resolves when the stream ends.
 *
 * fetch instead of axios: axios can't read a response piece by piece in the browser.
 */
export async function analyze(
  question: string,
  onEvent: (event: Exclude<AnalysisEvent, { type: 'error' }>) => void,
  signal: AbortSignal,
): Promise<Outcome<null>> {
  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(activeConnectionId === DEMO_CONNECTION_ID ? {} : { 'X-Connection-Id': activeConnectionId }),
      },
      body: JSON.stringify({ question }),
      signal,
    })
    if (!response.ok || !response.body) {
      const body = (await response.json().catch(() => undefined)) as Partial<ApiErrorBody> | undefined
      return { ok: false, error: fromErrorBody(body, response.status) }
    }

    let finished = false
    for await (const event of readLines(response.body)) {
      if (event.type === 'error') return { ok: false, error: fromErrorBody(event) }
      if (event.type === 'report') finished = true
      onEvent(event)
    }
    return finished
      ? { ok: true, result: null }
      : { ok: false, error: { kind: 'network', message: 'The connection to the server was lost during the analysis.' } }
  } catch {
    return signal.aborted
      ? { ok: false, error: { kind: 'cancelled', message: 'Cancelled' } }
      : { ok: false, error: { kind: 'network', message: "Can't reach the server. Check that the API is running." } }
  }
}

/** Network chunks can end in the middle of a line, so keep the rest for the next one. */
export async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<AnalysisEvent> {
  const reader = body.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader()
  let rest = ''
  while (true) {
    const { done, value } = await reader.read()
    rest += value ?? ''
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as AnalysisEvent
    if (done) break
  }
  if (rest.trim()) yield JSON.parse(rest) as AnalysisEvent
}

/** Check connection details without keeping the connection. */
export function testConnection(input: ConnectionInput): Promise<Outcome<ConnectionSummary>> {
  return attempt(async () => (await http.post<{ summary: ConnectionSummary }>('/connections/test', input)).data.summary)
}

/** Connect a database; the returned id goes in X-Connection-Id. */
export function createConnection(
  input: ConnectionInput,
): Promise<Outcome<{ connection: PublicConnection; summary: ConnectionSummary }>> {
  return attempt(async () => {
    const { data } = await http.post<{ connection: PublicConnection; summary: ConnectionSummary }>('/connections', input)
    return { connection: data.connection, summary: data.summary }
  })
}

export interface ConnectionCheck {
  connection: PublicConnection
  tableCount: number
  viewCount: number
}

/** Is this connection still open on the server? */
export function checkConnection(id: string, signal?: AbortSignal): Promise<Outcome<ConnectionCheck>> {
  return attempt(async () => {
    const headers = id === DEMO_CONNECTION_ID ? {} : { 'X-Connection-Id': id }
    return (await http.get<ConnectionCheck>('/connections/current', { headers, signal, timeout: 8000 })).data
  })
}

/** Close a connection on the server. */
export function deleteConnection(id: string): Promise<Outcome<unknown>> {
  return attempt(async () => (await http.delete('/connections/current', { headers: { 'X-Connection-Id': id } })).data)
}

/** Schema of the active database (for suggested questions). */
export function fetchSchema(signal?: AbortSignal): Promise<Outcome<DatabaseSchema>> {
  return attempt(async () => (await http.get<{ schema: DatabaseSchema }>('/schema', { signal })).data.schema)
}

function fromErrorBody(body: Partial<ApiErrorBody> | undefined, status?: number): AppError {
  const code = body?.code as AppErrorKind | undefined
  const kind: AppErrorKind = code && KNOWN_CODES.has(code) ? code : status === 400 ? 'bad_request' : 'unknown'
  return {
    kind,
    status,
    message: body?.message ?? `Request failed (${status})`,
    issues: body?.issues,
    clarification: body?.clarification,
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

    return fromErrorBody(body, status)
  }

  return { kind: 'unknown', message: 'Something went wrong' }
}
