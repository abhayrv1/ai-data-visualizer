import { Check, CircleAlert, FileDown, LoaderCircle, Sparkles, Square } from 'lucide-react'
import { useState } from 'react'
import type { Analysis } from '../hooks/useAnalysis'
import { explanationFor } from '../lib/resultText'
import { ErrorCard } from './ErrorCard'
import { Notice } from './Notice'
import { ResultCard } from './ResultCard'
import './AnalysisView.css'

interface AnalysisViewProps {
  analysis: Analysis
  databaseLabel: string
  onStop: () => void
  onRetry: () => void
}

/**
 * The agent at work. While it runs: what it is looking at. Afterwards: the answer in
 * plain English, then every chart with its explanation. How it got there (the list of
 * queries) folds away, because most people only want the answer.
 */
export function AnalysisView({ analysis, databaseLabel, onStop, onRetry }: AnalysisViewProps) {
  const { question, reason, phase, steps, pending, report, error, stopped } = analysis
  const [exporting, setExporting] = useState<'idle' | 'working' | 'failed'>('idle')
  const running = phase !== 'done'
  const answered = steps.filter((s) => s.ok).length

  const downloadPdf = async () => {
    setExporting('working')
    try {
      const { exportAnalysisPdf } = await import('../lib/pdf/exportPdf')
      await exportAnalysisPdf({ question, report: report!, steps, databaseLabel, generatedAt: new Date() })
      setExporting('idle')
    } catch (err) {
      console.error('PDF export failed', err)
      setExporting('failed')
    }
  }

  const stepList = (
    <ol className="analysis__steps">
      {phase === 'planning' && <Step state="active">Planning what to look at…</Step>}
      {steps.map((s, i) => (
        <Step key={i} state={s.ok ? 'done' : 'failed'} detail={s.ok ? undefined : s.reason}>
          {s.question}
        </Step>
      ))}
      {pending.map((q, i) => (
        <Step key={q} state={i === 0 ? 'active' : 'todo'}>
          {q}
        </Step>
      ))}
      {phase === 'querying' && pending.length === 0 && <Step state="active">Checking whether that is enough…</Step>}
      {phase === 'explaining' && <Step state="active">Writing the findings and checking every number…</Step>}
    </ol>
  )

  return (
    <div className="analysis">
      <section className="analysis__card" aria-busy={running}>
        <header className="analysis__header">
          <div>
            <p className="analysis__kicker">
              <Sparkles size={13} aria-hidden="true" /> Analysis
            </p>
            <h2 className="analysis__question">{question}</h2>
            {reason && running && <p className="analysis__reason">{reason}</p>}
          </div>
          {running && (
            <button type="button" className="analysis__button" onClick={onStop}>
              <Square size={11} fill="currentColor" aria-hidden="true" /> Stop
            </button>
          )}
          {report && (
            <button type="button" className="analysis__button" onClick={() => void downloadPdf()} disabled={exporting === 'working'}>
              {exporting === 'working' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <FileDown size={14} aria-hidden="true" />}
              {exporting === 'working' ? 'Preparing…' : 'PDF'}
            </button>
          )}
        </header>

        {report && (
          <div className="analysis__report" aria-live="polite">
            <p className="analysis__headline">{report.headline}</p>
            <ul className="analysis__findings">
              {report.findings.map((f, i) => (
                <li key={i}>{f.text}</li>
              ))}
            </ul>
          </div>
        )}

        {running ? (
          stepList
        ) : (
          <details className="analysis__how" open={!report}>
            <summary>
              How this was found · {answered} {answered === 1 ? 'query' : 'queries'}
            </summary>
            {stepList}
          </details>
        )}

        {report && <p className="analysis__footnote">Written by AI. Every number was checked against the query results.</p>}
        {stopped && <Notice tone="info">Stopped. The steps finished so far are below.</Notice>}
        {exporting === 'failed' && <Notice tone="danger">The PDF couldn't be created. Try again.</Notice>}
      </section>

      {error && !stopped && <ErrorCard question={question} error={error} onRetry={onRetry} />}

      {steps.map(
        (s, i) =>
          s.ok && (
            <ResultCard
              key={i}
              question={s.question}
              result={s.result}
              databaseLabel={databaseLabel}
              explanation={report ? explanationFor(report, i + 1) : ''}
            />
          ),
      )}
    </div>
  )
}

type StepState = 'done' | 'active' | 'todo' | 'failed'
const STATE_TEXT: Record<StepState, string> = { done: 'done', active: 'running', todo: 'waiting', failed: 'no answer' }

function Step({ state, detail, children }: { state: StepState; detail?: string; children: React.ReactNode }) {
  return (
    <li className={`analysis__step analysis__step--${state}`}>
      <span className="analysis__icon" aria-hidden="true">
        {state === 'done' && <Check size={13} />}
        {state === 'active' && <LoaderCircle size={13} className="spin" />}
        {state === 'failed' && <CircleAlert size={13} />}
      </span>
      <span>
        {children} <span className="sr-only">({STATE_TEXT[state]})</span>
        {detail && <span className="analysis__detail">{detail}</span>}
      </span>
    </li>
  )
}
