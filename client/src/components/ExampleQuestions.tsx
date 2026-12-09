import { EXAMPLE_QUESTIONS } from '../lib/exampleQuestions'
import './ExampleQuestions.css'

interface ExampleQuestionsProps {
  onPick: (question: string) => void
  compact?: boolean
}

export function ExampleQuestions({ onPick, compact = false }: ExampleQuestionsProps) {
  const questions = compact ? EXAMPLE_QUESTIONS.slice(0, 3) : EXAMPLE_QUESTIONS
  return (
    <div className="examples" role="list" aria-label="Example questions">
      {questions.map((q) => (
        <button key={q} type="button" role="listitem" className="examples__chip" onClick={() => onPick(q)}>
          {q}
        </button>
      ))}
    </div>
  )
}
