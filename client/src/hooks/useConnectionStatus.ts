import { useEffect, useState } from 'react'
import { checkHealth } from '../api/client'

export type ConnectionStatus = 'checking' | 'online' | 'offline'

const POLL_MS = 30_000

/** Polls /api/database/health so the sidebar can show whether asking will work. */
export function useConnectionStatus(): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>('checking')

  useEffect(() => {
    const controller = new AbortController()

    const check = async () => {
      const ok = await checkHealth(controller.signal)
      if (!controller.signal.aborted) setStatus(ok ? 'online' : 'offline')
    }

    check()
    const timer = setInterval(check, POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])

  return status
}
