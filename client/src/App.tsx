import { BarChart3, Menu, Plus } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { QueryResult } from './api/types'
import { selectChart, type ChartType } from './charts/selectChart'
import { ErrorCard } from './components/ErrorCard'
import { ExampleQuestions } from './components/ExampleQuestions'
import { HistoryList } from './components/HistoryList'
import { LoadingSteps } from './components/LoadingSteps'
import { QuestionBox } from './components/QuestionBox'
import { ResultCard } from './components/ResultCard'
import { Sidebar } from './components/Sidebar'
import { useAskQuestion } from './hooks/useAskQuestion'
import { useHistory, type HistoryEntry } from './hooks/useHistory'
import './App.css'

function App() {
  const [draft, setDraft] = useState('')
  const { state, ask, show, reset } = useAskQuestion()
  const history = useHistory()
  const [navOpen, setNavOpen] = useState(false)
  const closeNav = useCallback(() => setNavOpen(false), [])
  // Results from this session, so revisiting a question doesn't call the AI again.
  const results = useRef(new Map<string, QueryResult>())

  const submit = async (question: string) => {
    setDraft(question)
    const next = await ask(question)

    if (next.status === 'success') {
      results.current.set(question, next.result)
      history.record({ question, outcome: 'ok', summary: summarize(next.result) })
    } else if (next.status === 'error' && next.error.kind !== 'cancelled' && next.error.kind !== 'network') {
      history.record({ question, outcome: next.error.kind === 'unanswerable' ? 'unanswerable' : 'error' })
    }
  }

  const pickFromHistory = (entry: HistoryEntry) => {
    closeNav()
    const cached = results.current.get(entry.question)
    if (cached) {
      setDraft(entry.question)
      show(entry.question, cached)
    } else {
      void submit(entry.question)
    }
  }

  const newQuestion = () => {
    closeNav()
    reset()
    setDraft('')
    document.getElementById('question')?.focus()
  }

  return (
    <div className="app">
      <Sidebar open={navOpen} onClose={closeNav}>
        <button type="button" className="new-question" onClick={newQuestion}>
          <Plus size={15} aria-hidden="true" /> New question
        </button>
        <HistoryList
          entries={history.entries}
          activeQuestion={state.status === 'idle' ? undefined : state.question}
          onPick={pickFromHistory}
          onRemove={history.remove}
          onClear={history.clear}
        />
      </Sidebar>

      <main className="main">
        <div className="mobile-bar">
          <button
            type="button"
            className="mobile-bar__menu"
            onClick={() => setNavOpen(true)}
            aria-label="Open menu"
            aria-controls="sidebar"
            aria-expanded={navOpen}
          >
            <Menu size={20} />
          </button>
          <span className="mobile-bar__brand">
            <BarChart3 size={16} aria-hidden="true" /> Data Visualizer
          </span>
        </div>
        <div className="main__inner">
          {state.status === 'idle' && (
            <header className="intro">
              <h1>Ask your database a question</h1>
              <p>Plain English in, a chart out. Every query is read-only.</p>
            </header>
          )}

          <QuestionBox value={draft} onChange={setDraft} onSubmit={submit} busy={state.status === 'loading'} />
          <ExampleQuestions onPick={submit} compact={state.status !== 'idle'} />

          {state.status === 'loading' && <LoadingSteps question={state.question} startedAt={state.startedAt} />}

          {state.status === 'success' && (
            // New result → fresh card (automatic chart type, panels closed)
            <ResultCard key={resultKey(state.question, state.result.sql.text)} question={state.question} result={state.result} />
          )}

          {state.status === 'error' && (
            <ErrorCard question={state.question} error={state.error} onRetry={() => void submit(state.question)} />
          )}
        </div>
      </main>
    </div>
  )
}

function resultKey(question: string, sql: string): string {
  return `${question}\u0000${sql}`
}

const TYPE_NAMES: Record<ChartType, string> = {
  bar: 'Bar chart',
  line: 'Line chart',
  pie: 'Pie chart',
  scatter: 'Scatter plot',
  number: 'Number',
  table: 'Table',
}

/** "Bar chart · 16 rows" for the history list. */
function summarize(result: QueryResult): string {
  const { type } = selectChart(result.columns, result.rows, { groupsOverlap: result.warnings.length > 0 })
  return `${TYPE_NAMES[type]} · ${result.rowCount.toLocaleString('en-US')} ${result.rowCount === 1 ? 'row' : 'rows'}`
}

export default App
