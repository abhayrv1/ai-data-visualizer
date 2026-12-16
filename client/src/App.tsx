import { BarChart3, Menu, Plus } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { ConnectionSummary, PublicConnection, QueryResult } from './api/types'
import { ClarifyCard } from './components/ClarifyCard'
import { ConnectDialog } from './components/ConnectDialog'
import { ConnectionPicker } from './components/ConnectionPicker'
import { Notice } from './components/Notice'
import { useConnections } from './hooks/useConnections'
import { useConnectionStatus } from './hooks/useConnectionStatus'
import { selectChart, type ChartType } from './charts/selectChart'
import { ErrorCard } from './components/ErrorCard'
import { ExampleQuestions } from './components/ExampleQuestions'
import { HistoryList } from './components/HistoryList'
import { LoadingSteps } from './components/LoadingSteps'
import { QuestionBox } from './components/QuestionBox'
import { ResultCard } from './components/ResultCard'
import { Sidebar } from './components/Sidebar'
import { useAskQuestion } from './hooks/useAskQuestion'
import { historyKey, useHistory, type HistoryEntry } from './hooks/useHistory'
import { useSuggestedQuestions } from './hooks/useSuggestedQuestions'
import './App.css'

function App() {
  const db = useConnections()
  const status = useConnectionStatus(db.active.id, db.forget)
  // Answers and the draft belong to the active database: switching shows a clean slate.
  const { state, ask, show, reset } = useAskQuestion(db.active.id)
  const [draftFor, setDraftFor] = useState({ connectionId: db.active.id, text: '' })
  const draft = draftFor.connectionId === db.active.id ? draftFor.text : ''
  const setDraft = (text: string) => setDraftFor({ connectionId: db.active.id, text })
  const history = useHistory(historyKey(db.active))
  const suggestions = useSuggestedQuestions(db.active)
  const [navOpen, setNavOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [justConnected, setJustConnected] = useState<ConnectionSummary | null>(null)
  const closeNav = useCallback(() => setNavOpen(false), [])
  // Results from this session, so revisiting a question doesn't call the AI again.
  // Keyed by database + question: the same question means different things per database.
  const results = useRef(new Map<string, QueryResult>())
  const cacheKey = (question: string) => `${db.active.id}\u0000${question}`

  const submit = async (question: string) => {
    setDraft(question)
    const next = await ask(question)

    if (next.status === 'success') {
      results.current.set(cacheKey(question), next.result)
      history.record({ question, outcome: 'ok', summary: summarize(next.result) })
    } else if (next.status === 'error' && next.error.kind === 'connection_not_found') {
      db.forget(db.active.id) // server closed it: back to the demo, user is told
    } else if (
      next.status === 'error' &&
      !['cancelled', 'network', 'needs_clarification'].includes(next.error.kind) // the picked option gets its own entry
    ) {
      history.record({ question, outcome: next.error.kind === 'unanswerable' ? 'unanswerable' : 'error' })
    }
  }

  const onConnected = (connection: PublicConnection, summary: ConnectionSummary) => {
    setConnecting(false)
    closeNav()
    db.add(connection)
    setJustConnected(summary)
  }

  const pickFromHistory = (entry: HistoryEntry) => {
    closeNav()
    const cached = results.current.get(cacheKey(entry.question))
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
      <Sidebar status={status} open={navOpen} onClose={closeNav}>
        <ConnectionPicker
          connections={db.connections}
          active={db.active}
          onSelect={(id) => {
            setJustConnected(null)
            db.select(id)
          }}
          onRemove={(id) => void db.remove(id)}
          onConnectNew={() => setConnecting(true)}
        />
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
          {db.expired.length > 0 && (
            <Notice tone="info">
              The connection to {db.expired.join(', ')} was closed (the server restarted or it was idle). You're back on the
              sample database.{' '}
              <button type="button" className="link-button" onClick={() => { db.dismissExpired(); setConnecting(true) }}>
                Connect again
              </button>
            </Notice>
          )}
          {justConnected && db.active.kind === 'user' && (
            <Notice tone="info">
              Connected to <strong>{justConnected.database}</strong>: {justConnected.tableCount}{' '}
              {justConnected.tableCount === 1 ? 'table' : 'tables'}, {justConnected.relationshipCount} relationships. Ask it
              anything.
            </Notice>
          )}
          {justConnected?.warnings.map((w) => (
            <Notice key={w} tone="warning">
              {w}
            </Notice>
          ))}

          {state.status === 'idle' && (
            <header className="intro">
              <h1>Ask your database a question</h1>
              <p>
                {db.active.kind === 'demo'
                  ? 'Plain English in, a chart out. Every query is read-only.'
                  : `Asking ${db.active.database}. Plain English in, a chart out. Every query is read-only.`}
              </p>
            </header>
          )}

          <QuestionBox
            value={draft}
            onChange={setDraft}
            onSubmit={submit}
            busy={state.status === 'loading'}
            placeholder={suggestions[1] ?? suggestions[0]}
          />
          <ExampleQuestions questions={suggestions} onPick={submit} compact={state.status !== 'idle'} />

          {state.status === 'loading' && <LoadingSteps question={state.question} startedAt={state.startedAt} />}

          {state.status === 'success' && (
            // New result → fresh card (automatic chart type, panels closed)
            <ResultCard
              key={resultKey(state.question, state.result.sql.text)}
              question={state.question}
              result={state.result}
              databaseLabel={db.active.label}
            />
          )}

          {state.status === 'error' && state.error.kind === 'needs_clarification' && state.error.clarification ? (
            <ClarifyCard question={state.question} clarification={state.error.clarification} onPick={submit} />
          ) : state.status === 'error' && (
            <ErrorCard question={state.question} error={state.error} onRetry={() => void submit(state.question)} />
          )}
        </div>
      </main>

      {connecting && <ConnectDialog onClose={() => setConnecting(false)} onConnected={onConnected} />}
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
