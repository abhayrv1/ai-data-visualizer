import { useEffect, useState } from 'react'
import { checkConnection } from '../api/client'

export type ConnectionStatus = 'checking' | 'online' | 'offline' | 'closed'

const POLL_MS = 30_000

/**
 * Polls the active connection so the sidebar can show whether asking will work.
 * "closed" = the server no longer has this connection (restart, idle timeout).
 */
export function useConnectionStatus(connectionId: string, onClosed?: (id: string) => void): ConnectionStatus {
  // Remember which connection the status belongs to; a fresh connection reads as
  // "checking" until its first answer, without resetting state in the effect.
  const [checked, setChecked] = useState<{ id: string; status: ConnectionStatus } | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    const check = async () => {
      const outcome = await checkConnection(connectionId, controller.signal)
      if (controller.signal.aborted) return
      if (outcome.ok) setChecked({ id: connectionId, status: 'online' })
      else if (outcome.error.kind === 'connection_not_found') {
        setChecked({ id: connectionId, status: 'closed' })
        onClosed?.(connectionId)
      } else setChecked({ id: connectionId, status: 'offline' })
    }

    check()
    const timer = setInterval(check, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [connectionId, onClosed])

  return checked?.id === connectionId ? checked.status : 'checking'
}
