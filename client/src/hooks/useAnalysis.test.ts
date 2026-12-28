import { describe, expect, it } from 'vitest'
import { readLines } from '../api/client'
import type { AnalysisEvent } from '../api/types'
import { applyEvent, type Analysis } from './useAnalysis'

const start: Analysis = { id: '1', question: 'Why?', phase: 'planning', steps: [], pending: [] }
const step = (question: string): Extract<AnalysisEvent, { type: 'step' }> => ({ type: 'step', step: { question, ok: false, reason: 'x' } })

describe('applyEvent', () => {
  it('moves questions from pending to done, and accepts more after a review', () => {
    let a = applyEvent(start, { type: 'plan', questions: ['A', 'B'] })
    expect(a).toMatchObject({ phase: 'querying', pending: ['A', 'B'] })
    a = applyEvent(applyEvent(a, step('A')), step('B'))
    expect(a.pending).toEqual([])
    a = applyEvent(applyEvent(a, { type: 'plan', questions: ['C'] }), step('C'))
    expect(a.steps.map((s) => s.question)).toEqual(['A', 'B', 'C'])
    a = applyEvent(applyEvent(a, { type: 'explaining' }), { type: 'report', report: { headline: 'H', findings: [], explanations: [] } })
    expect(a).toMatchObject({ phase: 'done', report: { headline: 'H' } })
  })
})

describe('readLines', () => {
  it('puts lines back together that the network cut in half, even inside a character', async () => {
    const bytes = new TextEncoder().encode('{"type":"plan","questions":["Café?"]}\n{"type":"explaining"}\n')
    for (const size of [1, 7, 1000]) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size))
          c.close()
        },
      })
      const events: AnalysisEvent[] = []
      for await (const e of readLines(body)) events.push(e)
      expect(events).toEqual([{ type: 'plan', questions: ['Café?'] }, { type: 'explaining' }])
    }
  })
})
