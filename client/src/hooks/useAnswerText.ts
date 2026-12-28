import { useEffect, useState } from 'react'
import { fetchAnswerText } from '../api/client'

/** Texts of this session, so reopening a question from the history shows them at once. */
const known = new Map<string, string | null>()

/**
 * The answer in words for a chart. It arrives a moment after the chart itself.
 * If it can't be written (AI over its limit), the chart simply stays without text:
 * the answer is an extra, not worth an error message.
 */
export function useAnswerText(answerId: string | undefined): { text: string | null; loading: boolean } {
  const [loaded, setLoaded] = useState<{ id: string; text: string | null } | null>(null)

  useEffect(() => {
    if (!answerId || known.has(answerId)) return
    const controller = new AbortController()
    void fetchAnswerText(answerId, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return
      const text = outcome.ok ? outcome.result : null
      if (outcome.ok) known.set(answerId, text)
      setLoaded({ id: answerId, text })
    })
    return () => controller.abort()
  }, [answerId])

  if (!answerId) return { text: null, loading: false }
  if (known.has(answerId)) return { text: known.get(answerId)!, loading: false }
  return loaded?.id === answerId ? { text: loaded.text, loading: false } : { text: null, loading: true }
}
