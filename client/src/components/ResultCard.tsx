import { Code, FileDown, LoaderCircle, Sparkles, Table2 } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import type { QueryResult } from '../api/types'
import { useAnswerText } from '../hooks/useAnswerText'
import { selectChart, type ChartType } from '../charts/selectChart'
import { limitNotice, resultSubtitle, sourceTables } from '../lib/resultText'
import { ChartTypeSwitcher } from './ChartTypeSwitcher'
import { DataTable } from './DataTable'
import { Notice } from './Notice'
import { SqlView } from './SqlView'
import './ResultCard.css'

// Recharts is most of the bundle; load it with the first chart, not with the page.
const ChartView = lazy(() => import('../charts/ChartView').then((m) => ({ default: m.ChartView })))

interface ResultCardProps {
  question: string
  result: QueryResult
  /** Which database answered, printed in the PDF footer. */
  databaseLabel: string
  /** Offer the agent for a closer look. Not given for the agent's own steps. */
  onAnalyze?: () => void
  /** Text for a chart of an analysis. A single question fetches its own answer. */
  explanation?: string
}

type ExportState = 'idle' | 'working' | 'failed'

type Panel = 'data' | 'sql' | null

/**
 * Datawrapper-style card: the question is the headline, a one-line subtitle says
 * what is measured, the chart is the hero, and a quiet footer names the source.
 * The chart type can be overridden; the raw rows and the SQL are one click away.
 *
 * Render with a `key` per result: a new result starts again from the automatic
 * chart type with panels closed.
 */
export function ResultCard({ question, result, databaseLabel, onAnalyze, explanation }: ResultCardProps) {
  const spec = useMemo(
    () => selectChart(result.columns, result.rows, { groupsOverlap: result.warnings.length > 0 }),
    [result],
  )
  const [chosen, setChosen] = useState<ChartType | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [exporting, setExporting] = useState<ExportState>('idle')

  const answer = useAnswerText(explanation === undefined ? result.answerId : undefined)
  const text = explanation ?? answer.text

  const type = chosen && spec.available.includes(chosen) ? chosen : spec.type
  const togglePanel = (p: Exclude<Panel, null>) => setPanel((current) => (current === p ? null : p))
  const subtitle = resultSubtitle(spec, result)

  const downloadPdf = async () => {
    setExporting('working')
    try {
      // The PDF code (jsPDF, svg2pdf, autotable) is only downloaded on first use.
      const { exportPdf, reportInput } = await import('../lib/pdf/exportPdf')
      // Same chart type as on screen, including the user's own choice.
      await exportPdf({ ...reportInput(question, result, databaseLabel, new Date(), text ?? undefined), type })
      setExporting('idle')
    } catch (err) {
      console.error('PDF export failed', err)
      setExporting('failed')
    }
  }

  return (
    <article className="result-card">
      <header className="result-card__header">
        <div className="result-card__heading">
          <h2 className="result-card__title">{question}</h2>
          <p className="result-card__subtitle">{subtitle}</p>
        </div>
        <ChartTypeSwitcher
          available={spec.available}
          value={type}
          auto={spec.type}
          autoReason={spec.reason}
          onChange={setChosen}
        />
      </header>

      {(result.warnings.length > 0 || result.limitReached) && (
        <div className="result-card__notices">
          {result.warnings.map((w) => (
            <Notice key={w} tone="warning">
              {w}
            </Notice>
          ))}
          {result.limitReached && (
            <Notice tone="info">{limitNotice(result.rowCount)}</Notice>
          )}
        </div>
      )}

      <div className="result-card__body">
        {type === 'table' ? (
          <DataTable columns={result.columns} rows={result.rows} />
        ) : (
          <Suspense fallback={<div className="result-card__chart-loading" aria-busy="true" />}>
            <ChartView type={type} spec={spec} rows={result.rows} />
          </Suspense>
        )}
      </div>

      {(text || answer.loading) && (
        <div className="result-card__answer" aria-live="polite" aria-busy={answer.loading}>
          {text ?? (
            <>
              <span className="sr-only">Writing the answer…</span>
              <span className="result-card__answer-line" aria-hidden="true" />
              <span className="result-card__answer-line" aria-hidden="true" />
            </>
          )}
        </div>
      )}

      <footer className="result-card__footer">
        <span>
          Source: {sourceTables(result).join(', ')} · {result.llm.model}
        </span>
        <span className="result-card__actions">
          {onAnalyze && (
            <button type="button" onClick={onAnalyze} title="Investigate this question with several queries">
              <Sparkles size={14} aria-hidden="true" /> Analyze deeper
            </button>
          )}
          {type !== 'table' && (
            <button
              type="button"
              className={panel === 'data' ? 'is-active' : undefined}
              aria-expanded={panel === 'data'}
              onClick={() => togglePanel('data')}
            >
              <Table2 size={14} aria-hidden="true" /> Data
            </button>
          )}
          <button
            type="button"
            className={panel === 'sql' ? 'is-active' : undefined}
            aria-expanded={panel === 'sql'}
            onClick={() => togglePanel('sql')}
          >
            <Code size={14} aria-hidden="true" /> SQL
          </button>
          <button
            type="button"
            onClick={() => void downloadPdf()}
            disabled={exporting === 'working'}
            aria-busy={exporting === 'working'}
            title="Download the chart, data and SQL as a PDF"
          >
            {exporting === 'working' ? (
              <LoaderCircle size={14} aria-hidden="true" className="spin" />
            ) : (
              <FileDown size={14} aria-hidden="true" />
            )}{' '}
            {exporting === 'working' ? 'Preparing…' : 'PDF'}
          </button>
        </span>
      </footer>

      {exporting === 'failed' && (
        <Notice tone="danger">
          The PDF couldn't be created. Try again, or switch to another chart type.{' '}
          <button type="button" className="link-button" onClick={() => setExporting('idle')}>
            Dismiss
          </button>
        </Notice>
      )}

      {panel === 'data' && type !== 'table' && <DataTable columns={result.columns} rows={result.rows} />}
      {panel === 'sql' && <SqlView result={result} />}
    </article>
  )
}
