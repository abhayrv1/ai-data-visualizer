import { describe, expect, it } from 'vitest'
import type { OutputColumn } from '../api/types'
import { columnLabel, describeMeasure, formatMeasure } from './format'

const revenue: OutputColumn = { name: 'revenue', category: 'number', sourceTable: 'payment', sourceColumn: 'amount', aggregate: 'sum' }
const previous: OutputColumn = { ...revenue, name: 'revenue_previous', role: 'previous', period: '2023' }
const change: OutputColumn = { ...revenue, name: 'revenue_change', role: 'change' }
const changePct: OutputColumn = { ...revenue, name: 'revenue_change_pct', role: 'change_pct', unit: 'percent' }

describe('labels of compared periods', () => {
  it('names the period in charts and tables', () => {
    expect(describeMeasure({ ...revenue, period: '2024' })).toBe('Total amount (2024)')
    expect(describeMeasure(previous)).toBe('Total amount (2023)')
    expect(describeMeasure(change)).toBe('Total amount: change')
    expect(describeMeasure(changePct)).toBe('Total amount: change (%)')
    expect([previous, change, changePct].map(columnLabel)).toEqual(['revenue (2023)', 'revenue change', 'revenue change (%)'])
  })

  it('uses the name of a calculation, with its unit when the name lacks it', () => {
    const calc = (name: string, unit?: OutputColumn['unit']): OutputColumn => ({ ...revenue, name, sourceColumn: name, calculated: true, unit })
    expect(describeMeasure(calc('avg_order_value'))).toBe('avg order value')
    expect(describeMeasure(calc('margin', 'percent'))).toBe('margin (%)')
    expect(describeMeasure(calc('percent_of_films', 'percent'))).toBe('percent of films')
    expect(describeMeasure(calc('time_kept', 'days'))).toBe('time kept (days)')
  })
})

it('counts things, not their ids', () => {
  const count: OutputColumn = { name: 'n', category: 'number', sourceTable: 'payment', sourceColumn: 'payment_id', aggregate: 'count' }
  expect(describeMeasure(count)).toBe('Number of payments')
  expect(describeMeasure({ ...count, sourceColumn: 'customer_id', aggregate: 'count_distinct' })).toBe('Number of different customers')
})

describe('formatMeasure', () => {
  it('adds % and a plus sign for increases', () => {
    expect(formatMeasure(4.6102, changePct)).toBe('+4.61%')
    expect(formatMeasure(-10.6, changePct)).toBe('-10.6%')
    expect(formatMeasure(224.23, change)).toBe('+224.23')
    expect(formatMeasure(26505.44, revenue)).toBe('26,505.44')
    expect(formatMeasure(null, changePct)).toBe('—')
  })
})
