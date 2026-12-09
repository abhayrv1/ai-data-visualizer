import { Code, Table2 } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import type { QueryResult } from '../api/types'
import { describeMeasure, humanize } from '../charts/format'
import { selectChart, type ChartSpec, type ChartType } from '../charts/selectChart'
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
}

type Panel = 'data' | 'sql' | null

/**
 * Datawrapper-style card: the question is the headline, a one-line subtitle says
 * what is measured, the chart is the hero, and a quiet footer names the source.
 * The chart type can be overridden; the raw rows and the SQL are one click away.
 *
 * Render with a `key` per result: a new result starts again from the automatic
 * chart type with panels closed.
 */
export function ResultCard({ question, result }: ResultCardProps) {
  const spec = useMemo(
    () => selectChart(result.columns, result.rows, { groupsOverlap: result.warnings.length > 0 }),
    [result],
  )
  const [chosen, setChosen] = useState<ChartType | null>(null)
  const [panel, setPanel] = useState<Panel>(null)

  const type = chosen && spec.available.includes(chosen) ? chosen : spec.type
  const togglePanel = (p: Exclude<Panel, null>) => setPanel((current) => (current === p ? null : p))

  return (
    <article className="result-card">
      <header className="result-card__header">
        <div className="result-card__heading">
          <h2 className="result-card__title">{question}</h2>
          <p className="result-card__subtitle">{subtitle(spec, result)}</p>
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
            <Notice tone="info">
              Showing the first {result.rowCount.toLocaleString('en-US')} rows. Ask a narrower question to see the rest.
            </Notice>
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

      <footer className="result-card__footer">
        <span>
          Source: {sourceTables(result).join(', ')} · {result.llm.model}
        </span>
        <span className="result-card__actions">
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
        </span>
      </footer>

      {panel === 'data' && type !== 'table' && <DataTable columns={result.columns} rows={result.rows} />}
      {panel === 'sql' && <SqlView result={result} />}
    </article>
  )
}

function subtitle(spec: ChartSpec, result: QueryResult): string {
  const what = spec.measures.map(describeMeasure).join(', ')
  const by = spec.labelColumns.map((c) => humanize(c.name)).join(' ')
  const head = what ? (by && spec.type !== 'number' ? `${what} by ${by}` : what) : ''
  const rows = `${result.rowCount.toLocaleString('en-US')} ${result.rowCount === 1 ? 'row' : 'rows'}`
  const time = result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`
  return [head, rows, time].filter(Boolean).join(' · ')
}

function sourceTables(result: QueryResult): string[] {
  return [...new Set(result.columns.map((c) => c.sourceTable))]
}
