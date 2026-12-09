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
  /** e.g. "Bar chart · 16 rows" */
  summary?: string
}

const STORAGE_KEY = 'data-visualizer.history.v1'
const MAX_ENTRIES = 30

function load(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, MAX_ENTRIES) : []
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

export function useHistory() {
  const [entries, setEntries] = useState<HistoryEntry[]>(load)

  useEffect(() => save(entries), [entries])

  /** Add a question at the top; asking the same question again moves it up. */
  const record = useCallback((entry: Omit<HistoryEntry, 'id' | 'askedAt'>) => {
    setEntries((current) => {
      const rest = current.filter((e) => e.question.toLowerCase() !== entry.question.toLowerCase())
      const next: HistoryEntry = { ...entry, id: crypto.randomUUID(), askedAt: Date.now() }
      return [next, ...rest].slice(0, MAX_ENTRIES)
    })
  }, [])

  const remove = useCallback((id: string) => setEntries((current) => current.filter((e) => e.id !== id)), [])
  const clear = useCallback(() => setEntries([]), [])

  return { entries, record, remove, clear }
}
