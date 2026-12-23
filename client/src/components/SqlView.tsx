import { Check, Copy } from 'lucide-react'
import { useState } from 'react'
import type { QueryResult } from '../api/types'
import './SqlView.css'

/*
 * Shows what actually ran: the parameterized SQL our compiler produced, the
 * values sent separately as $1, $2..., and the intent JSON the AI returned.
 * Seeing "$1" next to its value is the visible proof that values are never
 * pasted into the SQL text.
 */
interface SqlViewProps {
  result: QueryResult
}

const KEYWORDS =
  /\b(SELECT|FROM|JOIN|ON|WHERE|AND|OR|NOT EXISTS|EXISTS|FILTER|OVER|WINDOW|PARTITION BY|RANGE BETWEEN|PRECEDING|GROUP BY|HAVING|ORDER BY|LIMIT|AS|ASC|DESC|NULLS LAST|ILIKE|ESCAPE|BETWEEN|IS NOT NULL|IS NULL|ANY|ALL|DISTINCT)\b/g

export function SqlView({ result }: SqlViewProps) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.sql.text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard can be blocked (permissions, insecure context); the text is selectable anyway.
    }
  }

  const attempts = result.llm.attempts.length

  return (
    <div className="sql-view">
      <div className="sql-view__code">
        <button type="button" className="sql-view__copy" onClick={copy} aria-label="Copy SQL">
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        <pre>
          <code>{highlight(result.sql.text)}</code>
        </pre>
      </div>

      {result.sql.values.length > 0 && (
        <div className="sql-view__params">
          <h3>Parameters</h3>
          <p className="sql-view__note">Sent to Postgres separately from the SQL text, so they can never change the query.</p>
          <dl>
            {result.sql.values.map((v, i) => (
              <div key={i}>
                <dt>${i + 1}</dt>
                <dd>{JSON.stringify(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <details className="sql-view__intent">
        <summary>
          What the AI returned · {result.llm.model} · {attempts} {attempts === 1 ? 'attempt' : 'attempts'}
        </summary>
        <pre>
          <code>{JSON.stringify(result.intent, null, 2)}</code>
        </pre>
      </details>
    </div>
  )
}

/** Tiny highlighter: wraps SQL keywords in spans. React escapes everything else. */
function highlight(sql: string) {
  const parts: (string | React.JSX.Element)[] = []
  let last = 0
  for (const match of sql.matchAll(KEYWORDS)) {
    const index = match.index ?? 0
    if (index > last) parts.push(sql.slice(last, index))
    parts.push(
      <span key={index} className="sql-kw">
        {match[0]}
      </span>,
    )
    last = index + match[0].length
  }
  parts.push(sql.slice(last))
  return parts
}
