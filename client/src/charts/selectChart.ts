import type { OutputColumn, Row } from '../api/types'

/*
 * Chart auto-selection: look at the SHAPE of a result (which columns are dates,
 * categories or numbers, and how many rows) and pick the chart that reads best.
 *
 *   date + number(s)              → line    (trends over time)
 *   few parts of a whole          → pie     (≤ 6 non-negative counts/sums)
 *   category + number(s)          → bar     (comparisons; up to 50 bars)
 *   number + number, no category  → scatter (relationship between two measures)
 *   a single value                → number  (one big figure)
 *   change from period to period  → bar     (columns going up and down)
 *   anything else                 → table
 *
 * It uses the column metadata the server's compiler sends (category, aggregate,
 * bucket), not guesses from the values, so "customer_id" is never mistaken for a
 * measure. It also returns every chart type that would make sense, for the
 * user's manual override, and a one-line reason the UI can show.
 */

export type ChartType = 'bar' | 'line' | 'pie' | 'scatter' | 'number' | 'table'

export const CHART_ORDER: ChartType[] = ['bar', 'line', 'pie', 'scatter', 'number', 'table']

export const LIMITS = {
  /** More slices than this and a pie is unreadable; use bars. */
  pieMaxSlices: 6,
  /** Most bars we draw before falling back to a table. */
  barMaxCategories: 50,
  /** A line needs at least two points. */
  lineMinPoints: 2,
  /** Fewer points than this and a scatter shows nothing. */
  scatterMinPoints: 3,
} as const

export interface ChartSpec {
  /** The automatic choice. */
  type: ChartType
  /** Every type that makes sense for this result (always includes "table"). */
  available: ChartType[]
  /** One short sentence: why `type` was chosen. */
  reason: string
  /** Columns that label things (categories, ids, dates). */
  dimensions: OutputColumn[]
  /** Numeric columns to plot (the table always shows every column). */
  measures: OutputColumn[]
  /** The date/time dimension, if any (x axis of a line chart). */
  time?: OutputColumn
  /** Dimensions to show as labels: readable names win over ids. */
  labelColumns: OutputColumn[]
}

export interface SelectOptions {
  /**
   * The server warned that groups overlap (join fan-out): a row can be in several
   * groups, so slices would not add up to a whole. Pies are then misleading.
   */
  groupsOverlap?: boolean
}

/** "customer_id", "film_id", "id": numbers that name things rather than measure them. */
export function isIdLike(column: OutputColumn): boolean {
  return !column.aggregate && (column.name === 'id' || /_id$/i.test(column.name))
}

export function selectChart(columns: OutputColumn[], rows: Row[], options: SelectOptions = {}): ChartSpec {
  const aggregated = columns.some((c) => c.aggregate || (c.calculated && !c.perRow))

  // Measures: numbers that are computed (aggregates) or, in a plain list, numeric
  // values. In an aggregated query a plain number column was grouped by (e.g.
  // release_year, customer_id), so it labels groups instead.
  const numbers = columns.filter(
    (c) => c.category === 'number' && !isIdLike(c) && (aggregated ? Boolean(c.aggregate || c.calculated) : true),
  )
  const dimensions = columns.filter((c) => !numbers.includes(c) && c.category !== 'other')
  const time = dimensions.find((c) => c.category === 'datetime')
  // One row without labels is shown as big numbers: there, every number is useful.
  const measures = dimensions.length === 0 && rows.length === 1 ? numbers : plottable(numbers, time)
  const labelColumns = pickLabelColumns(dimensions)

  const available = availableTypes({ rows, measures, dimensions, time, options })
  const pick = (type: ChartType, reason: string): ChartSpec => ({
    type,
    available,
    reason,
    dimensions,
    measures,
    time,
    labelColumns,
  })

  const n = rows.length

  if (n === 0) return pick('table', 'No rows matched.')
  if (measures.length === 0) return pick('table', 'There is no number to plot, so the rows are shown as a table.')

  if (n === 1 && dimensions.length === 0) {
    return pick('number', measures.length === 1 ? 'A single value.' : 'A single row of values.')
  }

  if (time && dimensions.length === 1 && measures[0].role === 'change_pct') {
    return pick('bar', 'The change from one period to the next, so columns show the ups and downs.')
  }

  // Trend over time: exactly one dimension, and it's a date.
  if (time && dimensions.length === 1 && n >= LIMITS.lineMinPoints) {
    return pick('line', `"${time.name}" is a date and "${measures[0].name}" is a number, so a line shows the trend.`)
  }

  if (dimensions.length >= 1 && !time) {
    if (available.includes('pie') && n <= LIMITS.pieMaxSlices && isPartOfWhole(measures, rows)) {
      return pick('pie', `${n} groups that add up to a whole, so a pie shows each share.`)
    }
    if (n <= LIMITS.barMaxCategories) {
      return pick('bar', `"${labelColumns.map((c) => c.name).join(' ')}" with a number, so bars compare the groups.`)
    }
    return pick('table', `${n} groups are too many for a readable chart, so the rows are shown as a table.`)
  }

  if (dimensions.length === 0 && measures.length >= 2 && n >= LIMITS.scatterMinPoints) {
    return pick('scatter', `Two numbers per row, so a scatter plot shows how "${measures[0].name}" and "${measures[1].name}" relate.`)
  }

  return pick('table', 'This shape of result reads best as a table.')
}

/**
 * Numbers that make sense on ONE axis. Percentages next to amounts would be
 * invisible slivers, and a change next to its own totals only adds noise.
 */
function plottable(numbers: OutputColumn[], time?: OutputColumn): OutputColumn[] {
  const previous = numbers.find((c) => c.role === 'previous')
  if (previous) {
    // "Month over month": the change itself is the answer. Compared with last year or
    // another period, the two values side by side say more.
    if (time && previous.period?.startsWith('previous ')) return numbers.filter((c) => c.role === 'change_pct')
    return numbers.filter((c) => c.role !== 'change' && c.role !== 'change_pct')
  }
  const percentages = numbers.filter((c) => c.unit === 'percent')
  if (percentages.length > 0) return percentages
  // A per-row calculation is what was asked for; its inputs are context.
  const perRow = numbers.filter((c) => c.perRow)
  return perRow.length > 0 ? perRow : numbers
}

function availableTypes(args: {
  rows: Row[]
  measures: OutputColumn[]
  dimensions: OutputColumn[]
  time?: OutputColumn
  options: SelectOptions
}): ChartType[] {
  const { rows, measures, dimensions, time, options } = args
  const n = rows.length
  const types = new Set<ChartType>(['table'])
  if (n === 0 || measures.length === 0) return ['table']

  if (n === 1 && dimensions.length === 0) types.add('number')

  if (dimensions.length >= 1 && n <= 100) types.add('bar')

  // Lines need an ordered x axis: a date, or a numeric dimension like release_year.
  const ordered = time ?? dimensions.find((d) => d.category === 'number' && !isIdLike(d))
  if (ordered && dimensions.length === 1 && n >= LIMITS.lineMinPoints) types.add('line')

  if (
    dimensions.length >= 1 &&
    measures.length === 1 &&
    n >= 2 &&
    n <= 12 &&
    !options.groupsOverlap &&
    allNonNegative(rows, measures[0].name) &&
    (measures[0].unit !== 'percent' || isPartOfWhole(measures, rows))
  ) {
    types.add('pie')
  }

  const numericColumns = measures.length + dimensions.filter((d) => d.category === 'number' && !isIdLike(d)).length
  if (numericColumns >= 2 && n >= LIMITS.scatterMinPoints) types.add('scatter')

  return CHART_ORDER.filter((t) => types.has(t))
}

/**
 * Counts and sums split a whole; averages, minimums and maximums don't. Shares do,
 * if all of them are there (not after "only groups above 10%" or a top 5).
 */
function isPartOfWhole(measures: OutputColumn[], rows: Row[]): boolean {
  if (measures.length === 1 && measures[0].role === 'share') {
    const total = rows.reduce((acc, r) => acc + (Number(r[measures[0].name]) || 0), 0)
    return Math.abs(total - 100) < 0.5
  }
  return (
    measures.length === 1 &&
    (measures[0].aggregate === 'count' || measures[0].aggregate === 'count_distinct' || measures[0].aggregate === 'sum')
  )
}

function allNonNegative(rows: Row[], key: string): boolean {
  return rows.every((r) => typeof r[key] === 'number' && (r[key] as number) >= 0)
}

/** Prefer readable names (first_name, last_name) over ids when both are present. */
function pickLabelColumns(dimensions: OutputColumn[]): OutputColumn[] {
  const readable = dimensions.filter((d) => !isIdLike(d))
  return readable.length > 0 ? readable : dimensions
}
