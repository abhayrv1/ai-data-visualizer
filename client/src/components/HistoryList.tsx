import { CircleAlert, Sparkles, X } from 'lucide-react'
import type { HistoryEntry } from '../hooks/useHistory'
import './HistoryList.css'

interface HistoryListProps {
  entries: HistoryEntry[]
  activeQuestion?: string
  activeMode?: HistoryEntry['mode']
  onPick: (entry: HistoryEntry) => void
  onRemove: (id: string) => void
  onClear: () => void
}

export function HistoryList({ entries, activeQuestion, activeMode, onPick, onRemove, onClear }: HistoryListProps) {
  return (
    <nav className="history" aria-label="Question history">
      <div className="history__head">
        <h2>History</h2>
        {entries.length > 0 && (
          <button type="button" className="history__clear" onClick={onClear}>
            Clear
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <p className="history__empty">Your questions will show up here.</p>
      ) : (
        <ul className="history__list">
          {entries.map((entry) => {
            const active = entry.question === activeQuestion && entry.mode === activeMode
            return (
              <li key={entry.id} className={`history__item${active ? ' history__item--active' : ''}`}>
                <button
                  type="button"
                  className="history__pick"
                  onClick={() => onPick(entry)}
                  aria-current={active ? 'true' : undefined}
                  title={entry.question}
                >
                  <span className="history__question">{entry.question}</span>
                  <span className="history__meta">
                    {entry.mode === 'analysis' && <Sparkles size={11} aria-hidden="true" />}
                    {entry.outcome !== 'ok' && <CircleAlert size={11} aria-hidden="true" />}
                    {entry.summary ?? (entry.outcome === 'unanswerable' ? "Couldn't answer" : 'Failed')} ·{' '}
                    {relativeTime(entry.askedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  className="history__remove"
                  onClick={() => onRemove(entry.id)}
                  aria-label={`Remove "${entry.question}" from history`}
                >
                  <X size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </nav>
  )
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

function relativeTime(timestamp: number): string {
  const seconds = Math.round((timestamp - Date.now()) / 1000)
  const abs = Math.abs(seconds)
  if (abs < 60) return 'just now'
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour')
  return rtf.format(Math.round(seconds / 86400), 'day')
}
