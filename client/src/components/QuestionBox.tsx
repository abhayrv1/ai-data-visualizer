import { ArrowUp, LoaderCircle, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import './QuestionBox.css'

export const MIN_QUESTION_LENGTH = 3
export const MAX_QUESTION_LENGTH = 500

interface QuestionBoxProps {
  value: string
  onChange: (value: string) => void
  onSubmit: (question: string) => void
  /** Let the agent investigate with several queries. */
  onAnalyze: (question: string) => void
  busy: boolean
  /** An example of a good question for this database. */
  placeholder?: string
}

export function QuestionBox({ value, onChange, onSubmit, onAnalyze, busy, placeholder = 'Ask a question about your data' }: QuestionBoxProps) {
  const [hint, setHint] = useState<string | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)

  // Grow with the text (up to the CSS max-height), like a chat composer.
  useEffect(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [value])

  const send = (to: (question: string) => void) => {
    const question = value.trim()
    if (question.length < MIN_QUESTION_LENGTH) {
      setHint('Type a question first, like "Revenue per month".')
      textarea.current?.focus()
      return
    }
    setHint(null)
    to(question)
  }

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    send(onSubmit)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter asks; Shift+Enter makes a new line.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  const remaining = MAX_QUESTION_LENGTH - value.length

  return (
    <form className="question-box" onSubmit={submit}>
      <label htmlFor="question" className="sr-only">
        Your question
      </label>
      <div className={`question-box__field${hint ? ' question-box__field--invalid' : ''}`}>
        <textarea
          id="question"
          ref={textarea}
          rows={1}
          value={value}
          maxLength={MAX_QUESTION_LENGTH}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(e.target.value)
            if (hint) setHint(null)
          }}
          onKeyDown={onKeyDown}
          aria-invalid={hint ? true : undefined}
          aria-describedby={hint ? 'question-hint' : undefined}
          autoFocus
        />
        <button
          type="button"
          className="question-box__analyze"
          onClick={() => send(onAnalyze)}
          title="Investigate with several queries and explain the findings"
        >
          <Sparkles size={15} aria-hidden="true" /> Analyze
        </button>
        <button type="submit" className="question-box__submit" aria-label={busy ? 'Asking' : 'Ask'}>
          {busy ? <LoaderCircle size={18} className="spin" /> : <ArrowUp size={18} strokeWidth={2.25} />}
        </button>
      </div>
      <div className="question-box__meta">
        {hint ? (
          <span id="question-hint" className="question-box__hint">
            {hint}
          </span>
        ) : (
          <span>Enter for one chart · Analyze for a "why" question with several steps</span>
        )}
        {remaining < 100 && <span>{remaining} characters left</span>}
      </div>
    </form>
  )
}
