import { useEffect, useState } from 'react'
import { fetchSchema } from '../api/client'
import type { PublicConnection } from '../api/types'
import { EXAMPLE_QUESTIONS } from '../lib/exampleQuestions'
import { suggestQuestions } from '../lib/suggestQuestions'

/**
 * Example questions for the active database: the curated list for the sample
 * database, questions built from the schema for anything else.
 */
export function useSuggestedQuestions(connection: PublicConnection): string[] {
  const [loaded, setLoaded] = useState<{ id: string; questions: string[] } | null>(null)

  useEffect(() => {
    if (connection.kind === 'demo') return
    const controller = new AbortController()
    fetchSchema(controller.signal).then((outcome) => {
      if (controller.signal.aborted) return
      setLoaded({ id: connection.id, questions: outcome.ok ? suggestQuestions(outcome.result) : [] })
    })
    return () => controller.abort()
  }, [connection.id, connection.kind])

  if (connection.kind === 'demo') return EXAMPLE_QUESTIONS
  return loaded?.id === connection.id ? loaded.questions : []
}
