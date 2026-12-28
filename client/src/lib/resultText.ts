import type { QueryResult } from '../api/types'
import { describeMeasure, humanize } from '../charts/format'
import type { ChartSpec } from '../charts/selectChart'

/*
 * Sentences about a result, shared by the result card and the PDF so both say
 * exactly the same thing.
 */

/** "Total amount by rating · 5 rows · 412 ms" */
export function resultSubtitle(spec: ChartSpec, result: QueryResult): string {
  // Several big numbers each have their own label; listing them again only adds noise.
  const labelled = spec.type === 'number' && spec.measures.length > 1
  const what = labelled ? '' : spec.measures.map(describeMeasure).join(', ')
  const by = spec.labelColumns.map((c) => humanize(c.name)).join(' ')
  const head = what ? (by && spec.type !== 'number' ? `${what} by ${by}` : what) : ''
  const rows = `${result.rowCount.toLocaleString('en-US')} ${result.rowCount === 1 ? 'row' : 'rows'}`
  const time = result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`
  return [head, rows, time].filter(Boolean).join(' · ')
}

/** Tables the numbers came from, in column order, without repeats. */
export function sourceTables(result: QueryResult): string[] {
  return [...new Set(result.columns.map((c) => c.sourceTable))]
}

export function limitNotice(rowCount: number): string {
  return `Showing the first ${rowCount.toLocaleString('en-US')} rows. Ask a narrower question to see the rest.`
}
