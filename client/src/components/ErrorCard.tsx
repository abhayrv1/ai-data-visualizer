import { CircleAlert, Info, RotateCcw, TriangleAlert } from 'lucide-react'
import type { AppError } from '../api/client'
import './ErrorCard.css'

/*
 * Every failure gets: what happened (title), why / what it means (body), and what
 * to do next (tips or a retry). Raw codes and stack traces never reach the user;
 * validation details sit behind "Details" for the curious.
 */

type Tone = 'info' | 'warning' | 'danger'

interface Copy {
  tone: Tone
  title: string
  body?: string
  tips?: string[]
  retry?: boolean
}

function copyFor(error: AppError): Copy {
  switch (error.kind) {
    case 'unanswerable':
      return {
        tone: 'info',
        title: "This question can't be answered from your data yet",
        body: error.message,
        tips: [
          'Ask about one kind of thing at a time, e.g. "Revenue per category".',
          'Not supported yet: "either ... or ..." across different columns, comparing with an average, and forecasts.',
        ],
      }
    case 'invalid_intent':
      return {
        tone: 'warning',
        title: "Couldn't turn that into a query",
        body: "The AI's answer didn't fit your database, even after a second try.",
        tips: ['Try rephrasing with the names of things in your data, like "films", "payments" or "customers".'],
      }
    case 'llm_not_configured':
      return {
        tone: 'danger',
        title: "The AI isn't set up",
        body: 'Add GEMINI_API_KEY to server/.env, then restart the server.',
      }
    case 'llm_error':
      return {
        tone: 'warning',
        title: "The AI service didn't respond",
        body: 'It may be busy or out of quota. Try again in a minute.',
        retry: true,
      }
    case 'timeout':
      return {
        tone: 'warning',
        title: 'The query took too long',
        body: 'It was stopped after 5 seconds to protect the database.',
        tips: ['Narrow it down, for example with a shorter date range or fewer groups.'],
        retry: true,
      }
    case 'query_failed':
      return {
        tone: 'danger',
        title: "The database couldn't run this query",
        body: 'Something went wrong while running it. Try again, or rephrase the question.',
        retry: true,
      }
    case 'bad_request':
      return { tone: 'warning', title: 'Check your question', body: error.message }
    case 'network':
      return {
        tone: 'danger',
        title: "Can't reach the server",
        body: 'Start the API (npm run dev in the server folder) and try again.',
        retry: true,
      }
    default:
      return { tone: 'danger', title: 'Something went wrong', body: error.message, retry: true }
  }
}

const ICONS = { info: Info, warning: TriangleAlert, danger: CircleAlert }

interface ErrorCardProps {
  question: string
  error: AppError
  onRetry: () => void
}

export function ErrorCard({ question, error, onRetry }: ErrorCardProps) {
  const copy = copyFor(error)
  const Icon = ICONS[copy.tone]

  return (
    <article className={`error-card error-card--${copy.tone}`} role={copy.tone === 'danger' ? 'alert' : 'status'}>
      <p className="error-card__question">{question}</p>
      <div className="error-card__head">
        <Icon size={20} aria-hidden="true" className="error-card__icon" />
        <h2>{copy.title}</h2>
      </div>
      {copy.body && <p className="error-card__body">{copy.body}</p>}
      {copy.tips && (
        <ul className="error-card__tips">
          {copy.tips.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      )}
      {(copy.retry || (error.issues && error.issues.length > 0)) && (
        <div className="error-card__actions">
          {copy.retry && (
            <button type="button" onClick={onRetry}>
              <RotateCcw size={14} aria-hidden="true" /> Try again
            </button>
          )}
          {error.issues && error.issues.length > 0 && (
            <details className="error-card__details">
              <summary>Details</summary>
              <ul>
                {error.issues.map((issue, i) => (
                  <li key={i}>
                    {issue.path.length > 0 && <code>{issue.path.join('.')}</code>} {issue.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </article>
  )
}
