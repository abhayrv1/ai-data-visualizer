import { useCallback, useEffect, useRef, useState } from 'react'
import { askQuestion, type AppError } from '../api/client'
import type { QueryResult } from '../api/types'

export type AskState =
  | { status: 'idle' }
  | { status: 'loading'; question: string; startedAt: number }
  | { status: 'success'; question: string; result: QueryResult }
  | { status: 'error'; question: string; error: AppError }

/**
 * One question at a time. Asking again cancels the request still in flight, so a
 * slow first answer can never overwrite a newer one ("last question wins").
 *
 * Each state remembers which database it came from. When the active database
 * changes, the hook reports "idle" (derived, no reset effect) and cancels any
 * request still running, so an answer from one database is never shown under
 * another.
 */
export function useAskQuestion(connectionId: string) {
  const [stored, setStored] = useState<{ connectionId: string; state: AskState }>({
    connectionId,
    state: { status: 'idle' },
  })
  const inFlight = useRef<AbortController | null>(null)

  // Switching database (or unmounting) abandons the request in flight.
  useEffect(() => () => inFlight.current?.abort(), [connectionId])

  const state: AskState = stored.connectionId === connectionId ? stored.state : { status: 'idle' }

  const ask = useCallback(
    async (question: string): Promise<AskState> => {
      inFlight.current?.abort()
      const controller = new AbortController()
      inFlight.current = controller

      setStored({ connectionId, state: { status: 'loading', question, startedAt: Date.now() } })
      const outcome = await askQuestion(question, controller.signal)

      // A newer question (or another database) replaced this one: drop the stale answer.
      if (controller.signal.aborted) return { status: 'idle' }

      const next: AskState = outcome.ok
        ? { status: 'success', question, result: outcome.result }
        : { status: 'error', question, error: outcome.error }
      setStored({ connectionId, state: next })
      return next
    },
    [connectionId],
  )

  /** Show a result we already have (e.g. from history) without calling the API. */
  const show = useCallback(
    (question: string, result: QueryResult) => {
      inFlight.current?.abort()
      setStored({ connectionId, state: { status: 'success', question, result } })
    },
    [connectionId],
  )

  const reset = useCallback(() => {
    inFlight.current?.abort()
    setStored({ connectionId, state: { status: 'idle' } })
  }, [connectionId])

  return { state, ask, show, reset }
}
