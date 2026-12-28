import { useCallback, useEffect, useRef, useState } from 'react'
import { analyze, type AppError } from '../api/client'
import type { AnalysisEvent, AnalysisReport, AnalysisStep } from '../api/types'

/** Everything known about one run of the agent, growing while it works. */
export interface Analysis {
  id: string
  question: string
  /** Why the AI chose several queries; missing if the user asked for it ("Analyze deeper"). */
  reason?: string
  /** "planning" → "querying" → "explaining" → done (report, error or stopped). */
  phase: 'planning' | 'querying' | 'explaining' | 'done'
  /** Finished queries, in order. */
  steps: AnalysisStep[]
  /** Planned questions that haven't been answered yet; the first one is running. */
  pending: string[]
  report?: AnalysisReport
  error?: AppError
  stopped?: boolean
}

/** Apply one event from the server's stream. Pure, so it can be tested without a server. */
export function applyEvent(a: Analysis, event: Exclude<AnalysisEvent, { type: 'error' }>): Analysis {
  switch (event.type) {
    case 'plan':
      return { ...a, phase: 'querying', pending: [...a.pending, ...event.questions] }
    case 'step': {
      const pending = a.pending.slice(1)
      return { ...a, steps: [...a.steps, event.step], pending }
    }
    case 'explaining':
      return { ...a, phase: 'explaining' }
    case 'report':
      return { ...a, phase: 'done', report: event.report }
  }
}

/**
 * One analysis at a time, tied to the database it was started on (same pattern as
 * useAskQuestion): switching database hides it and cancels it.
 */
export function useAnalysis(connectionId: string) {
  const [stored, setStored] = useState<{ connectionId: string; analysis: Analysis } | null>(null)
  const inFlight = useRef<AbortController | null>(null)

  useEffect(() => () => inFlight.current?.abort(), [connectionId])

  const start = useCallback(
    async (question: string, reason?: string): Promise<Analysis> => {
      inFlight.current?.abort()
      const controller = new AbortController()
      inFlight.current = controller

      let current: Analysis = { id: crypto.randomUUID(), question, reason, phase: 'planning', steps: [], pending: [] }
      const update = (next: Analysis) => {
        current = next
        // A newer run (or another database) may own the screen by now.
        if (inFlight.current === controller) setStored({ connectionId, analysis: next })
      }
      update(current)

      const outcome = await analyze(question, (event) => update(applyEvent(current, event)), controller.signal)
      if (!outcome.ok) {
        const stopped = outcome.error.kind === 'cancelled'
        update({ ...current, phase: 'done', pending: [], error: outcome.error, stopped })
      }
      return current
    },
    [connectionId],
  )

  /** Stop, but keep the finished steps on screen. */
  const stop = useCallback(() => inFlight.current?.abort(), [])

  const reset = useCallback(() => {
    inFlight.current?.abort()
    inFlight.current = null
    setStored(null)
  }, [])

  /** Show an analysis from this session again, without calling the AI. */
  const show = useCallback(
    (analysis: Analysis) => {
      inFlight.current?.abort()
      inFlight.current = null
      setStored({ connectionId, analysis })
    },
    [connectionId],
  )

  return { analysis: stored?.connectionId === connectionId ? stored.analysis : null, start, stop, reset, show }
}
