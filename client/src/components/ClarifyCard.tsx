import { MessageCircleQuestion } from 'lucide-react'
import type { Clarification } from '../api/types'
import './ClarifyCard.css'

interface ClarifyCardProps {
  question: string
  clarification: Clarification
  onPick: (question: string) => void
}

/**
 * The AI found the question ambiguous ("best customers": by money or by rentals?).
 * Each option is a complete question, so picking one just asks it — the same
 * path as typing it, with its own history entry and chart.
 */
export function ClarifyCard({ question, clarification, onPick }: ClarifyCardProps) {
  return (
    <section className="clarify-card" aria-live="polite">
      <p className="clarify-card__question">{question}</p>
      <div className="clarify-card__head">
        <MessageCircleQuestion size={18} aria-hidden="true" className="clarify-card__icon" />
        <h2>{clarification.question}</h2>
      </div>
      <ul className="clarify-card__options">
        {clarification.options.map((option) => (
          <li key={option}>
            <button type="button" onClick={() => onPick(option)}>
              {option}
            </button>
          </li>
        ))}
      </ul>
      <p className="clarify-card__hint">Or rephrase your question above with the detail you have in mind.</p>
    </section>
  )
}
