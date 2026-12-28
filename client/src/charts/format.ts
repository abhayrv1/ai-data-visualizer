import type { DateBucket, OutputColumn, Row } from '../api/types'

/*
 * Turning raw values into text people read. Kept separate from components so the
 * chart, table, tooltip and (later) PDF export all format the same way.
 */

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

/** Axis ticks and bar labels: 26505.44 → "26.5K". */
export function formatCompact(value: unknown): string {
  return typeof value === 'number' ? compact.format(value) : String(value ?? '')
}

/** Tooltips and tables: 26505.44 → "26,505.44". */
export function formatNumber(value: unknown): string {
  return typeof value === 'number' ? full.format(value) : String(value ?? '')
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * Dates arrive as "2022-06-14" (calendar dates, already UTC buckets from the
 * server) or as ISO timestamps. We read the parts from the string instead of
 * `new Date()` so no browser time zone can shift the day.
 */
export function formatDate(value: unknown, bucket?: DateBucket): string {
  if (typeof value !== 'string') return String(value ?? '')
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/)
  if (!m) return value
  const [, y, mo, d, hh, mm] = m
  const month = MONTHS[Number(mo) - 1]
  const day = Number(d)

  switch (bucket) {
    case 'year':
      return y
    case 'quarter':
      return `Q${Math.floor((Number(mo) - 1) / 3) + 1} ${y}`
    case 'month':
      return `${month} ${y}`
    case 'week':
      return `Week of ${day} ${month} ${y}`
    case 'day':
      return `${day} ${month} ${y}`
    default:
      return hh ? `${day} ${month} ${y}, ${hh}:${mm} UTC` : `${day} ${month} ${y}`
  }
}

/** A number with what its column says about it: "21.5%", and "+4.6%" for changes. */
export function formatMeasure(value: unknown, column: OutputColumn): string {
  if (typeof value !== 'number') return value === null || value === undefined ? '—' : String(value)
  const sign = (column.role === 'change' || column.role === 'change_pct') && value > 0 ? '+' : ''
  return `${sign}${formatNumber(value)}${column.unit === 'percent' ? '%' : ''}`
}

/** Any cell, by its column type. */
export function formatValue(value: unknown, column: OutputColumn): string {
  if (value === null || value === undefined) return '—'
  if (column.category === 'number') return formatMeasure(value, column)
  if (column.category === 'datetime') return formatDate(value, column.bucket)
  if (column.category === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

/** The label for a row: its label columns joined, e.g. "MARY SMITH". */
export function rowLabel(row: Row, labelColumns: OutputColumn[]): string {
  const parts = labelColumns.map((c) => formatValue(row[c.name], c)).filter((p) => p !== '—')
  return parts.length ? parts.join(' ') : '(empty)'
}

const AGGREGATE_WORDS = {
  count: 'Number of',
  count_distinct: 'Number of different',
  sum: 'Total',
  avg: 'Average',
  min: 'Lowest',
  max: 'Highest',
} as const

/** "revenue" (sum of amount) → "Total amount". Used for subtitles and legends. */
export function describeMeasure(column: OutputColumn): string {
  if (column.role === 'change' || column.role === 'change_pct') {
    const what = describeMeasure({ ...column, name: measureName(column), role: undefined, unit: undefined })
    return `${what}: change${column.role === 'change_pct' ? ' (%)' : ''}`
  }
  if (column.period) {
    return `${describeMeasure({ ...column, name: measureName(column), role: undefined, period: undefined })} (${column.period})`
  }
  // Counting ids means counting the things they stand for: "payment_id" → "payments".
  const countsIds = column.aggregate?.startsWith('count') && /.+_id$/i.test(column.sourceColumn)
  const source = countsIds ? pluralize(humanize(column.sourceColumn.slice(0, -3))) : humanize(column.sourceColumn)
  if (column.calculated) return withUnit(humanize(column.name), column)
  if (!column.aggregate) return humanize(column.name)
  if (column.aggregate === 'count') {
    return column.sourceColumn === '*' ? `Number of ${pluralize(humanize(column.sourceTable))}` : `Number of ${source}`
  }
  return `${AGGREGATE_WORDS[column.aggregate]} ${source}`
}

/** Table headers: the column's own name, plus period and unit. "revenue (2023)", "revenue change (%)". */
export function columnLabel(column: OutputColumn): string {
  const name = humanize(measureName(column))
  if (column.role === 'change') return `${name} change`
  if (column.role === 'change_pct') return `${name} change (%)`
  return column.period ? `${name} (${column.period})` : withUnit(humanize(column.name), column)
}

/** The measure a comparison column belongs to: "revenue_change_pct" → "revenue". */
function measureName(column: OutputColumn): string {
  return column.role && column.role !== 'share' ? column.name.slice(0, -(column.role.length + 1)) : column.name
}

/** Add "(%)" or "(days)" unless the name already says it. */
function withUnit(label: string, column: OutputColumn): string {
  if (column.unit === 'percent' && !/percent|share|pct|%/i.test(label)) return `${label} (%)`
  if (column.unit === 'days' && !/\bdays?\b/i.test(label)) return `${label} (days)`
  return label
}

/** "film" → "films", "film category" → "film categories" (table names are singular in most schemas). */
export function pluralize(noun: string): string {
  if (/[^aeiou]y$/i.test(noun)) return `${noun.slice(0, -1)}ies`
  if (/(s|x|z|ch|sh)$/i.test(noun)) return `${noun}es`
  return `${noun}s`
}

/** "total_spent" → "total spent". */
export function humanize(name: string): string {
  return name.replace(/_/g, ' ')
}
