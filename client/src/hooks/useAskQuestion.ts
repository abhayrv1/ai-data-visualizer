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
 */
export function useAskQuestion() {
  const [state, setState] = useState<AskState>({ status: 'idle' })
  const inFlight = useRef<AbortController | null>(null)

  useEffect(() => () => inFlight.current?.abort(), [])

  const ask = useCallback(async (question: string): Promise<AskState> => {
    inFlight.current?.abort()
    const controller = new AbortController()
    inFlight.current = controller

    setState({ status: 'loading', question, startedAt: Date.now() })
    const outcome = await askQuestion(question, controller.signal)

    // A newer question replaced this one: drop the stale answer.
    if (controller.signal.aborted) return { status: 'idle' }

    const next: AskState = outcome.ok
      ? { status: 'success', question, result: outcome.result }
      : { status: 'error', question, error: outcome.error }
    setState(next)
    return next
  }, [])

  /** Show a result we already have (e.g. from history) without calling the API. */
  const show = useCallback((question: string, result: QueryResult) => {
    inFlight.current?.abort()
    setState({ status: 'success', question, result })
  }, [])

  const reset = useCallback(() => {
    inFlight.current?.abort()
    setState({ status: 'idle' })
  }, [])

  return { state, ask, show, reset }
}
