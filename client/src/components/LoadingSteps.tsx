import { Check, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import './LoadingSteps.css'

/*
 * The server answers in one response, so these steps are paced by time, not by
 * real progress events. They still match what really happens, in order, and tell
 * the user why a few seconds pass (much better than a bare spinner). Timings are
 * based on the measured ~1.5s median for the whole pipeline.
 */
const STEPS = [
  { label: 'Understanding your question', after: 0 },
  { label: 'Building a safe, read-only SQL query', after: 1200 },
  { label: 'Running it on the database', after: 2200 },
]

interface LoadingStepsProps {
  question: string
  startedAt: number
}

export function LoadingSteps({ question, startedAt }: LoadingStepsProps) {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt)

  useEffect(() => {
    const timer = setInterval(() => setElapsed(Date.now() - startedAt), 200)
    return () => clearInterval(timer)
  }, [startedAt])

  const current = STEPS.reduce((idx, step, i) => (elapsed >= step.after ? i : idx), 0)

  return (
    <section className="loading" aria-live="polite" aria-busy="true">
      <p className="loading__question">{question}</p>
      <ol className="loading__steps">
        {STEPS.map((step, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : 'todo'
          return (
            <li key={step.label} className={`loading__step loading__step--${state}`}>
              <span className="loading__icon" aria-hidden="true">
                {state === 'done' ? <Check size={14} /> : state === 'active' ? <LoaderCircle size={14} className="spin" /> : null}
              </span>
              {step.label}
              {state === 'active' && '…'}
            </li>
          )
        })}
      </ol>
      {elapsed > 8000 && (
        <p className="loading__slow">Taking longer than usual. The AI service may be busy; a backup model is tried automatically.</p>
      )}
      <div className="loading__skeleton" aria-hidden="true">
        {[72, 58, 90, 40, 66].map((w, i) => (
          <span key={i} style={{ width: `${w}%` }} />
        ))}
      </div>
    </section>
  )
}
