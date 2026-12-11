import { useCallback, useEffect, useState } from 'react'
import { checkConnection, DEMO_CONNECTION_ID, deleteConnection, setActiveConnectionId } from '../api/client'
import type { PublicConnection } from '../api/types'

/*
 * The databases this browser has connected, and which one is active.
 *
 * Saved in localStorage: only each connection's id and label, never credentials
 * (the server keeps those, in memory). The id works like a password for that
 * connection, so it is kept as carefully as a session token.
 *
 * The server forgets connections when it restarts or after 2 idle hours. On load
 * we check each saved id; closed ones are dropped and reported, so the user knows
 * to connect again instead of meeting a confusing error later.
 */

export const DEMO_CONNECTION: PublicConnection = {
  id: DEMO_CONNECTION_ID,
  kind: 'demo',
  label: 'Sample database (Pagila)',
  database: 'ai_visualizer',
  schemaName: 'public',
}

const SAVED_KEY = 'data-visualizer.connections.v1'
const ACTIVE_KEY = 'data-visualizer.active-connection.v1'

function loadSaved(): PublicConnection[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]')
    return Array.isArray(parsed)
      ? parsed.filter((c): c is PublicConnection => typeof c?.id === 'string' && typeof c?.label === 'string')
      : []
  } catch {
    return []
  }
}

function loadActive(): string {
  try {
    return localStorage.getItem(ACTIVE_KEY) ?? DEMO_CONNECTION_ID
  } catch {
    return DEMO_CONNECTION_ID
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage blocked: connections last until the page is closed.
  }
}

export function useConnections() {
  const [saved, setSaved] = useState<PublicConnection[]>(loadSaved)
  const [activeId, setActiveId] = useState<string>(() => {
    const id = loadActive()
    setActiveConnectionId(id) // before the first request goes out
    return id
  })
  /** Labels of saved connections the server had closed, to tell the user once. */
  const [expired, setExpired] = useState<string[]>([])

  useEffect(() => store(SAVED_KEY, JSON.stringify(saved)), [saved])
  useEffect(() => {
    store(ACTIVE_KEY, activeId)
    setActiveConnectionId(activeId)
  }, [activeId])

  // On load: drop saved connections the server no longer has.
  useEffect(() => {
    const controller = new AbortController()
    const initial = loadSaved()
    Promise.all(initial.map(async (c) => ({ c, outcome: await checkConnection(c.id, controller.signal) }))).then(
      (checks) => {
        if (controller.signal.aborted) return
        const gone = checks.filter(({ outcome }) => !outcome.ok && outcome.error.kind === 'connection_not_found')
        if (gone.length === 0) return
        const goneIds = new Set(gone.map(({ c }) => c.id))
        setSaved((current) => current.filter((c) => !goneIds.has(c.id)))
        setActiveId((current) => (goneIds.has(current) ? DEMO_CONNECTION_ID : current))
        setExpired(gone.map(({ c }) => c.label))
      },
    )
    return () => controller.abort()
  }, [])

  const connections = [DEMO_CONNECTION, ...saved]
  const active = connections.find((c) => c.id === activeId) ?? DEMO_CONNECTION

  const select = useCallback((id: string) => setActiveId(id), [])

  /** Remember a new connection and switch to it. */
  const add = useCallback((connection: PublicConnection) => {
    setSaved((current) => [...current.filter((c) => c.id !== connection.id), connection])
    setActiveId(connection.id)
  }, [])

  /** Close on the server and forget. */
  const remove = useCallback(async (id: string) => {
    if (id === DEMO_CONNECTION_ID) return
    await deleteConnection(id)
    setSaved((current) => current.filter((c) => c.id !== id))
    setActiveId((current) => (current === id ? DEMO_CONNECTION_ID : current))
  }, [])

  /** The server says this connection is gone (e.g. while asking a question). */
  const forget = useCallback(
    (id: string) => {
      if (id === DEMO_CONNECTION_ID) return
      const gone = saved.find((c) => c.id === id)
      if (gone) setExpired([gone.label])
      setSaved((current) => current.filter((c) => c.id !== id))
      setActiveId((current) => (current === id ? DEMO_CONNECTION_ID : current))
    },
    [saved],
  )

  const dismissExpired = useCallback(() => setExpired([]), [])

  return { connections, active, select, add, remove, forget, expired, dismissExpired }
}
