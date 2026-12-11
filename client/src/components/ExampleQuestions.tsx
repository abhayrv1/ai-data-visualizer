import './ExampleQuestions.css'

interface ExampleQuestionsProps {
  questions: string[]
  onPick: (question: string) => void
  compact?: boolean
}

export function ExampleQuestions({ questions, onPick, compact = false }: ExampleQuestionsProps) {
  const shown = compact ? questions.slice(0, 3) : questions
  if (shown.length === 0) return null
  return (
    <div className="examples" role="list" aria-label="Example questions">
      {shown.map((q) => (
        <button key={q} type="button" role="listitem" className="examples__chip" onClick={() => onPick(q)}>
          {q}
        </button>
      ))}
    </div>
  )
}
