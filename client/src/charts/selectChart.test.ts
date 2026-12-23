import { describe, expect, it } from 'vitest'
import type { OutputColumn, Row } from '../api/types'
import { LIMITS, selectChart } from './selectChart'

// Small builders for the column metadata the server sends.
const col = (name: string, category: OutputColumn['category'], extra: Partial<OutputColumn> = {}): OutputColumn => ({
  name,
  category,
  sourceTable: 't',
  sourceColumn: name,
  ...extra,
})
const sum = (name: string) => col(name, 'number', { aggregate: 'sum' })
const count = (name: string) => col(name, 'number', { aggregate: 'count' })
const avg = (name: string) => col(name, 'number', { aggregate: 'avg' })
const rowsOf = (n: number, make: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => make(i))

describe('selectChart — automatic choice', () => {
  it('date bucket + sum → line (revenue per month)', () => {
    const spec = selectChart(
      [col('month', 'datetime', { bucket: 'month' }), sum('revenue')],
      rowsOf(55, (i) => ({ month: `2022-${i}`, revenue: 100 + i })),
    )
    expect(spec.type).toBe('line')
    expect(spec.time?.name).toBe('month')
    expect(spec.available).toEqual(['bar', 'line', 'table'])
  })

  it('few counted groups → pie (films per rating, 5 groups)', () => {
    const spec = selectChart(
      [col('rating', 'text'), count('film_count')],
      rowsOf(5, (i) => ({ rating: `R${i}`, film_count: 200 + i })),
    )
    expect(spec.type).toBe('pie')
    expect(spec.available).toContain('bar')
  })

  it('boolean groups → pie (active vs inactive customers)', () => {
    const spec = selectChart(
      [col('is_active', 'boolean'), count('customers')],
      [
        { is_active: true, customers: 987 },
        { is_active: false, customers: 12 },
      ],
    )
    expect(spec.type).toBe('pie')
  })

  it('many categories → bar (revenue per category, 16 groups)', () => {
    const spec = selectChart(
      [col('category', 'text'), sum('revenue')],
      rowsOf(16, (i) => ({ category: `c${i}`, revenue: 1000 - i })),
    )
    expect(spec.type).toBe('bar')
    // 16 slices is past the 12 a pie can show legibly, so it isn't even offered
    expect(spec.available).not.toContain('pie')
  })

  it('never a pie when groups overlap (join fan-out warning)', () => {
    const spec = selectChart(
      [col('category', 'text'), sum('revenue')],
      rowsOf(4, (i) => ({ category: `c${i}`, revenue: 10 })),
      { groupsOverlap: true },
    )
    expect(spec.type).toBe('bar')
    expect(spec.available).not.toContain('pie')
  })

  it('averages are not parts of a whole → bar, not pie', () => {
    const spec = selectChart(
      [col('rating', 'text'), avg('avg_length')],
      rowsOf(5, (i) => ({ rating: `R${i}`, avg_length: 110 + i })),
    )
    expect(spec.type).toBe('bar')
  })

  it('negative values → no pie', () => {
    const spec = selectChart(
      [col('rating', 'text'), sum('change')],
      [
        { rating: 'G', change: 5 },
        { rating: 'PG', change: -3 },
      ],
    )
    expect(spec.available).not.toContain('pie')
    expect(spec.type).toBe('bar')
  })

  it('ids are labels, readable names win (top customers with names)', () => {
    const spec = selectChart(
      [col('customer_id', 'number'), col('first_name', 'text'), col('last_name', 'text'), sum('total_spent')],
      rowsOf(10, (i) => ({ customer_id: i, first_name: 'A', last_name: `B${i}`, total_spent: 300 - i })),
    )
    expect(spec.type).toBe('bar')
    expect(spec.measures.map((m) => m.name)).toEqual(['total_spent'])
    expect(spec.labelColumns.map((c) => c.name)).toEqual(['first_name', 'last_name'])
  })

  it('only an id to label with → the id is the label', () => {
    const spec = selectChart(
      [col('customer_id', 'number'), sum('total_paid')],
      rowsOf(10, (i) => ({ customer_id: i, total_paid: 100 })),
    )
    expect(spec.type).toBe('bar')
    expect(spec.labelColumns.map((c) => c.name)).toEqual(['customer_id'])
  })

  it('a grouped number (release_year) is a dimension: bar, line allowed', () => {
    const spec = selectChart(
      [col('release_year', 'number'), count('film_count')],
      rowsOf(19, (i) => ({ release_year: 2006 + i, film_count: 50 })),
    )
    expect(spec.type).toBe('bar')
    expect(spec.dimensions.map((d) => d.name)).toEqual(['release_year'])
    expect(spec.available).toContain('line')
  })

  it('plain list: text + number → bar (films longer than 3 hours)', () => {
    const spec = selectChart(
      [col('title', 'text'), col('length', 'number')],
      rowsOf(39, (i) => ({ title: `F${i}`, length: 181 + (i % 5) })),
    )
    expect(spec.type).toBe('bar')
    expect(spec.measures.map((m) => m.name)).toEqual(['length'])
  })

  it(`more than ${LIMITS.barMaxCategories} groups → table`, () => {
    const spec = selectChart(
      [col('customer_id', 'number'), col('email', 'text'), count('rentals')],
      rowsOf(669, (i) => ({ customer_id: i, email: `e${i}`, rentals: 41 })),
    )
    expect(spec.type).toBe('table')
    expect(spec.reason).toContain('669 groups')
    expect(spec.available).toEqual(['table'])
  })

  it('two numbers, no category → scatter', () => {
    const spec = selectChart(
      [col('length', 'number'), col('replacement_cost', 'number')],
      rowsOf(40, (i) => ({ length: 60 + i, replacement_cost: 10 + (i % 20) })),
    )
    expect(spec.type).toBe('scatter')
  })

  it('single value → number', () => {
    const spec = selectChart([count('payment_count')], [{ payment_count: 3100 }])
    expect(spec.type).toBe('number')
    expect(spec.available).toEqual(['number', 'table'])
  })

  it('no rows → table', () => {
    const spec = selectChart([col('title', 'text')], [])
    expect(spec.type).toBe('table')
    expect(spec.available).toEqual(['table'])
  })

  it('no numbers at all (list of titles) → table only', () => {
    const spec = selectChart([col('title', 'text'), col('rating', 'text')], [{ title: 'A', rating: 'G' }])
    expect(spec.type).toBe('table')
    expect(spec.available).toEqual(['table'])
  })

  it('date + another dimension + number → table (needs a pivot, not one line)', () => {
    const spec = selectChart(
      [col('month', 'datetime', { bucket: 'month' }), col('category', 'text'), sum('revenue')],
      rowsOf(30, (i) => ({ month: `m${i % 10}`, category: `c${i % 3}`, revenue: 5 })),
    )
    expect(spec.type).toBe('table')
    expect(spec.available).not.toContain('line')
  })

  it("'other' columns (arrays) are ignored", () => {
    const spec = selectChart(
      [col('special_features', 'other'), col('title', 'text'), col('length', 'number')],
      rowsOf(5, (i) => ({ special_features: ['x'], title: `F${i}`, length: 100 })),
    )
    expect(spec.dimensions.map((d) => d.name)).toEqual(['title'])
  })

  it('always explains the choice', () => {
    const spec = selectChart(
      [col('month', 'datetime', { bucket: 'month' }), sum('revenue')],
      rowsOf(3, (i) => ({ month: `m${i}`, revenue: 1 })),
    )
    expect(spec.reason).toContain('"month" is a date')
  })
})

describe('selectChart — calculations and period comparisons', () => {
  const calc = (name: string, extra: Partial<OutputColumn> = {}) => col(name, 'number', { calculated: true, ...extra })
  const compared = (period: string) => [
    sum('revenue'),
    col('revenue_previous', 'number', { aggregate: 'sum', role: 'previous', period }),
    col('revenue_change', 'number', { aggregate: 'sum', role: 'change' }),
    col('revenue_change_pct', 'number', { aggregate: 'sum', role: 'change_pct', unit: 'percent' }),
  ]
  const names = (spec: ReturnType<typeof selectChart>) => spec.measures.map((m) => m.name)
  const values = { revenue: 10, revenue_previous: 8, revenue_change: 2, revenue_change_pct: 25 }

  it('a ratio per grouped number → the grouped number is a label, not a measure', () => {
    const spec = selectChart([col('rental_duration', 'number'), calc('cost_per_film')], rowsOf(5, (i) => ({ rental_duration: i, cost_per_film: i })))
    expect(names(spec)).toEqual(['cost_per_film'])
    expect(spec.type).toBe('bar')
  })

  it('per-row calculation → plots the result, not its inputs', () => {
    const spec = selectChart(
      [col('title', 'text'), col('replacement_cost', 'number'), calc('gap', { perRow: true })],
      rowsOf(10, (i) => ({ title: `t${i}`, replacement_cost: 20, gap: i })),
    )
    expect(names(spec)).toEqual(['gap'])
  })

  it('shares → pie only when they add up to 100%', () => {
    const columns = [col('rating', 'text'), count('films'), calc('share', { role: 'share', unit: 'percent' })]
    const all = selectChart(columns, rowsOf(4, (i) => ({ rating: `${i}`, films: 5, share: 25 })))
    expect(all.type).toBe('pie')
    expect(names(all)).toEqual(['share']) // not next to the counts, on the same axis
    const some = selectChart(columns, rowsOf(3, (i) => ({ rating: `${i}`, films: 5, share: 25 })))
    expect(some.type).toBe('bar')
    expect(some.available).not.toContain('pie')
  })

  it('two periods per category → bars side by side, without the change columns', () => {
    const spec = selectChart([col('rating', 'text'), ...compared('2023')], rowsOf(5, (i) => ({ rating: `${i}`, ...values })))
    expect(spec.type).toBe('bar')
    expect(names(spec)).toEqual(['revenue', 'revenue_previous'])
  })

  it('two periods in total → all four big numbers', () => {
    const spec = selectChart(compared('2023'), [values])
    expect(spec.type).toBe('number')
    expect(spec.measures).toHaveLength(4)
  })

  it('month over month → columns with the change in %', () => {
    const spec = selectChart([col('month', 'datetime', { bucket: 'month' }), ...compared('previous month')], rowsOf(12, (i) => ({ month: `2023-${i}`, ...values })))
    expect(spec.type).toBe('bar')
    expect(names(spec)).toEqual(['revenue_change_pct'])
  })

  it('compared with a year earlier → two lines', () => {
    const spec = selectChart([col('month', 'datetime', { bucket: 'month' }), ...compared('a year earlier')], rowsOf(12, (i) => ({ month: `2023-${i}`, ...values })))
    expect(spec.type).toBe('line')
    expect(names(spec)).toEqual(['revenue', 'revenue_previous'])
  })
})
