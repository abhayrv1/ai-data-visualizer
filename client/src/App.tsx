import { useState } from 'react'
import { ErrorCard } from './components/ErrorCard'
import { ExampleQuestions } from './components/ExampleQuestions'
import { LoadingSteps } from './components/LoadingSteps'
import { QuestionBox } from './components/QuestionBox'
import { ResultCard } from './components/ResultCard'
import { Sidebar } from './components/Sidebar'
import { useAskQuestion } from './hooks/useAskQuestion'
import './App.css'

function App() {
  const [draft, setDraft] = useState('')
  const { state, ask } = useAskQuestion()

  const submit = (question: string) => {
    setDraft(question)
    void ask(question)
  }

  return (
    <div className="app">
      <Sidebar />
      <main className="main">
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
            <ErrorCard question={state.question} error={state.error} onRetry={() => void ask(state.question)} />
          )}
        </div>
      </main>
    </div>
  )
}

function resultKey(question: string, sql: string): string {
  return `${question}\u0000${sql}`
}

export default App
