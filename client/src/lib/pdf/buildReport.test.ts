import { describe, expect, it } from 'vitest'
import type { OutputColumn, QueryResult, Row } from '../../api/types'
import { selectChart, type ChartType } from '../../charts/selectChart'
import { buildAnalysisReport, buildReport, type ChartGraphic, type ReportInput } from './buildReport'

// Builds real PDFs (without the chart SVG, which needs a browser) to check the
// layout code runs for every chart type and paginates long results.

const columns: OutputColumn[] = [
  { name: 'rating', category: 'text', sourceTable: 'film', sourceColumn: 'rating' },
  { name: 'film_count', category: 'number', sourceTable: 'film', sourceColumn: '*', aggregate: 'count' },
]

function input(rows: Row[], type: ChartType, cols = columns, extra: Partial<QueryResult> = {}): ReportInput {
  const result: QueryResult = {
    question: 'How many films per rating?',
    llm: { model: 'test-model', attempts: [] },
    intent: {},
    sql: { text: 'SELECT "rating" AS "rating", count(*) AS "film_count"\nFROM "public"."film"\nWHERE "rating" <> ALL($1)\nGROUP BY "rating"\nLIMIT $2', values: [['NC-17'], 1000] },
    columns: cols,
    rows,
    rowCount: rows.length,
    limitReached: false,
    warnings: [],
    durationMs: 12,
    ...extra,
  }
  return {
    question: 'How many films per rating? Ünïcödé — 東京',
    subtitle: 'Number of films by rating · 5 rows · 12 ms',
    notices: [{ tone: 'warning', text: 'Some films are counted in more than one group.' }],
    type,
    spec: selectChart(cols, rows),
    result,
    databaseLabel: 'Sample database (Pagila)',
    sourceTables: ['film'],
    generatedAt: new Date(2026, 11, 16, 9, 30),
  }
}

const ratings = ['G', 'PG', 'PG-13', 'R', 'NC-17'].map((rating, i) => ({ rating, film_count: 170 + i * 9 }))

function fakeChart(width: number, height: number) {
  const boxes: { x: number; y: number; width: number; height: number }[] = []
  const graphic: ChartGraphic = {
    width,
    height,
    draw: async (_doc, box) => {
      boxes.push(box)
    },
  }
  return { graphic, boxes }
}

describe('buildReport', () => {
  it.each<ChartType>(['bar', 'pie', 'table'])('lays out a one-page %s report', async (type) => {
    const chart = fakeChart(type === 'pie' ? 352 : 720, 300)
    const doc = await buildReport(input(ratings, type), type === 'table' ? null : chart.graphic)
    expect(doc.getNumberOfPages()).toBe(1)
    expect(chart.boxes).toHaveLength(type === 'table' ? 0 : 1)
    expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(1000)
  })

  it('scales the chart to the page width, inside the margins', async () => {
    const chart = fakeChart(720, 320)
    await buildReport(input(ratings, 'bar'), chart.graphic)
    const [box] = chart.boxes
    expect(box.x).toBe(48)
    expect(box.width).toBeCloseTo(595.28 - 96, 1)
    expect(box.height / box.width).toBeCloseTo(320 / 720, 5) // no distortion
  })

  it('shrinks a very tall bar chart to fit one page', async () => {
    const chart = fakeChart(720, 1600)
    await buildReport(input(ratings, 'bar'), chart.graphic)
    const [box] = chart.boxes
    expect(box.y + box.height).toBeLessThanOrEqual(841.89 - 48 - 30)
    expect(box.height / box.width).toBeCloseTo(1600 / 720, 5)
  })

  it('still makes a PDF when the chart could not be drawn', async () => {
    const doc = await buildReport(input(ratings, 'bar'), null)
    expect(doc.getNumberOfPages()).toBe(1)
  })

  it('draws big numbers for a single row', async () => {
    const cols: OutputColumn[] = [
      { name: 'total_amount', category: 'number', sourceTable: 'payment', sourceColumn: 'amount', aggregate: 'sum' },
      { name: 'payment_count', category: 'number', sourceTable: 'payment', sourceColumn: '*', aggregate: 'count' },
    ]
    const doc = await buildReport(input([{ total_amount: 67416.51, payment_count: 16049 }], 'number', cols), null)
    expect(doc.getNumberOfPages()).toBe(1)
  })

  it('spreads a 1,000-row table over pages', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ rating: `Customer ${i}`, film_count: i }))
    const doc = await buildReport(input(rows, 'table', columns, { limitReached: true }), null)
    expect(doc.getNumberOfPages()).toBeGreaterThan(10)
  })
})

describe('buildAnalysisReport', () => {
  it('puts the findings first, then every chart with a short table, then the SQL', async () => {
    const chart = fakeChart(720, 300)
    const many = Array.from({ length: 200 }, (_, i) => ({ rating: `Customer ${i}`, film_count: i }))
    const doc = await buildAnalysisReport({
      question: 'Why did revenue drop?',
      report: { headline: 'Fewer rentals.', findings: [{ text: 'Rentals fell by 16.1%.', step: 1 }, { text: 'A long finding. '.repeat(30), step: 3 }], explanations: [] },
      sections: [
        { input: { ...input(ratings, 'bar'), explanation: 'PG-13 has the most films. '.repeat(8) }, chart: chart.graphic },
        { input: input(many, 'table'), chart: null },
      ],
      databaseLabel: 'Sample database (Pagila)',
      generatedAt: new Date(2026, 11, 28, 9, 30),
    })
    expect(doc.getNumberOfPages()).toBe(3) // findings + first chart, 200 rows cut to 15, SQL
    expect(chart.boxes).toHaveLength(1)
  })
})
