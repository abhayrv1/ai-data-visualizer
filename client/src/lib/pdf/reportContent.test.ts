import { describe, expect, it } from 'vitest'
import type { OutputColumn } from '../../api/types'
import { describeParams, pdfFileName, pdfSafe, tableContent } from './reportContent'

describe('pdfFileName', () => {
  const day = new Date(2026, 11, 16, 9, 30)

  it('slugs the question and adds the date', () => {
    expect(pdfFileName('Which rating has the most films?', day)).toBe('which-rating-has-the-most-films-2026-12-16.pdf')
  })

  it('drops accents and symbols', () => {
    expect(pdfFileName('Café revenue — by "month" / 2022', day)).toBe('cafe-revenue-by-month-2022-2026-12-16.pdf')
  })

  it('keeps names short and never ends a slug with a dash', () => {
    const name = pdfFileName('how many '.repeat(20), day)
    expect(name.length).toBeLessThanOrEqual(60 + '-2026-12-16.pdf'.length)
    expect(name).not.toMatch(/--|-{2}2026/)
  })

  it('falls back when nothing is left', () => {
    expect(pdfFileName('???', day)).toBe('chart-2026-12-16.pdf')
  })
})

describe('describeParams', () => {
  it('shows each placeholder with a SQL-looking value', () => {
    expect(describeParams(['PG', 10, true, null, ['a', "O'Brien"]])).toEqual([
      "$1 = 'PG'",
      '$2 = 10',
      '$3 = true',
      '$4 = NULL',
      "$5 = ['a', 'O''Brien']",
    ])
  })
})

describe('tableContent', () => {
  const columns: OutputColumn[] = [
    { name: 'payment_month', category: 'datetime', sourceTable: 'payment', sourceColumn: 'payment_date', bucket: 'month' },
    { name: 'total_amount', category: 'number', sourceTable: 'payment', sourceColumn: 'amount', aggregate: 'sum' },
  ]

  it('formats cells like the app and marks number columns', () => {
    const t = tableContent(columns, [{ payment_month: '2022-02-01', total_amount: 26505.44 }, { payment_month: null, total_amount: 3 }])
    expect(t.head).toEqual(['payment month', 'total amount'])
    expect(t.body).toEqual([
      ['Feb 2022', '26,505.44'],
      ['—', '3'],
    ])
    expect(t.numeric).toEqual([false, true])
  })
})

describe('pdfSafe', () => {
  it('keeps what the built-in fonts can draw', () => {
    expect(pdfSafe('Café · 26,505 — “ok” €5')).toBe('Café · 26,505 — “ok” €5')
  })

  it('falls back to plain letters, then to ?', () => {
    expect(pdfSafe('Łódź Dvořák')).toBe('?ódz Dvorák')
    expect(pdfSafe('東京 ✓')).toBe('?? ?')
  })
})
