import { useMemo } from 'react'
import type { QueryResult } from '../api/types'
import { ChartView } from '../charts/ChartView'
import { describeMeasure, humanize } from '../charts/format'
import { selectChart, type ChartSpec } from '../charts/selectChart'
import { DataTable } from './DataTable'
import './ResultCard.css'

interface ResultCardProps {
  question: string
  result: QueryResult
}

/**
 * Datawrapper-style card: the question is the headline, a one-line subtitle says
 * what is measured, the chart is the hero, and a quiet footer names the source.
 */
export function ResultCard({ question, result }: ResultCardProps) {
  const spec = useMemo(
    () => selectChart(result.columns, result.rows, { groupsOverlap: result.warnings.length > 0 }),
    [result],
  )

  return (
    <article className="result-card">
      <header className="result-card__header">
        <div className="result-card__heading">
          <h2 className="result-card__title">{question}</h2>
          <p className="result-card__subtitle">{subtitle(spec, result)}</p>
        </div>
      </header>

      <div className="result-card__body">
        {spec.type === 'table' ? (
          <DataTable columns={result.columns} rows={result.rows} />
        ) : (
          <ChartView type={spec.type} spec={spec} rows={result.rows} />
        )}
      </div>

      <footer className="result-card__footer">
        <span>
          Source: {sourceTables(result).join(', ')} · {result.llm.model}
        </span>
      </footer>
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
