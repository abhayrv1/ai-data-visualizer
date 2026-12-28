import { useCallback, useEffect, useState } from 'react'

/*
 * Question history, saved in this browser (localStorage).
 *
 * Only the question and a short summary are stored, not the result rows: results
 * can be up to 1,000 rows and go stale when the data changes. Results from this
 * session are kept in memory instead (see App), so clicking a recent question is
 * instant without another AI call.
 *
 * localStorage can be missing or throw (private mode, blocked storage), so every
 * access is wrapped and the app works without it.
 */

export interface HistoryEntry {
  id: string
  question: string
  askedAt: number
  outcome: 'ok' | 'error' | 'unanswerable'
  /** Asked with "Analyze" (the agent); missing = a normal question. */
  mode?: 'analysis'
  /** e.g. "Bar chart · 16 rows" */
  summary?: string
  /**
   * Which database it was asked about: "demo", or the connection's label
   * (user@host:port/db). Not the connection id: that changes every time you
   * reconnect, the label doesn't, so history survives a reconnect.
   */
  database?: string
}

const STORAGE_KEY = 'data-visualizer.history.v1'
/** Kept per database, so one busy database can't push out another's history. */
const MAX_PER_DATABASE = 30
const DEMO_KEY = 'demo'

function load(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    // Entries saved before multi-database support belong to the demo database.
    return Array.isArray(parsed) ? parsed.filter(isEntry).map((e) => ({ ...e, database: e.database ?? DEMO_KEY })) : []
  } catch {
    return []
  }
}

function save(entries: HistoryEntry[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Storage full or blocked: history just won't survive a reload.
  }
}

function isEntry(value: unknown): value is HistoryEntry {
  const e = value as Partial<HistoryEntry> | null
  return Boolean(e && typeof e.id === 'string' && typeof e.question === 'string' && typeof e.askedAt === 'number')
}

/** History of one database; `database` is "demo" or the connection label. */
export function useHistory(database: string) {
  const [all, setAll] = useState<HistoryEntry[]>(load)

  useEffect(() => save(all), [all])

  const entries = all.filter((e) => e.database === database)

  /** Add a question at the top; asking the same question again moves it up. */
  const record = useCallback(
    (entry: Omit<HistoryEntry, 'id' | 'askedAt' | 'database'>) => {
      setAll((current) => {
        const same = (e: HistoryEntry) => e.database === database && e.mode === entry.mode && e.question.toLowerCase() === entry.question.toLowerCase()
        const next: HistoryEntry = { ...entry, database, id: crypto.randomUUID(), askedAt: Date.now() }
        const mine = [next, ...current.filter((e) => e.database === database && !same(e))].slice(0, MAX_PER_DATABASE)
        return [...mine, ...current.filter((e) => e.database !== database)]
      })
    },
    [database],
  )

  const remove = useCallback((id: string) => setAll((current) => current.filter((e) => e.id !== id)), [])
  /** Clears this database's history only. */
  const clear = useCallback(() => setAll((current) => current.filter((e) => e.database !== database)), [database])

  return { entries, record, remove, clear }
}

export function historyKey(connection: { kind: 'demo' | 'user'; label: string }): string {
  return connection.kind === 'demo' ? DEMO_KEY : connection.label
}
