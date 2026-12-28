import { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import type { AnalysisReport, QueryResult } from '../../api/types'
import { describeMeasure, formatMeasure, formatNumber, rowLabel } from '../../charts/format'
import type { ChartSpec, ChartType } from '../../charts/selectChart'
import { EXPORT_WIDTH, PRINT_COLORS } from './chartSvg'
import { describeParams, formatGeneratedAt, pdfSafe, tableContent } from './reportContent'

/*
 * Lays out the report on A4 pages with jsPDF. Everything is drawn as real PDF
 * content (text, vectors, a table), not a screenshot: it prints sharply, the
 * text can be selected and searched, and files stay small.
 *
 *   header line · question · subtitle · notices · chart · data table · SQL
 *   footer on every page: source tables, database, model, page x of y
 *
 * An analysis by the agent uses the same layout: first the answer with its findings,
 * then every chart with its explanation, and all the SQL together at the end, where it
 * doesn't get in the way of reading.
 */

/**
 * The chart as something that can draw itself into the PDF (exportPdf.ts wraps
 * the SVG with svg2pdf). Keeps this file free of DOM code, so tests run in Node.
 */
export interface ChartGraphic {
  width: number
  height: number
  draw(doc: jsPDF, box: { x: number; y: number; width: number; height: number }): Promise<void>
}

export interface ReportInput {
  question: string
  subtitle: string
  /** The answer in words, printed under the chart. */
  explanation?: string
  notices: { tone: 'warning' | 'info'; text: string }[]
  /** The chart type on screen, so the PDF matches what the user chose. */
  type: ChartType
  spec: ChartSpec
  result: QueryResult
  databaseLabel: string
  sourceTables: string[]
  generatedAt: Date
}

export interface AnalysisReportInput {
  question: string
  report: AnalysisReport
  /** One per answered query. */
  sections: { input: ReportInput; chart: ChartGraphic | null }[]
  databaseLabel: string
  generatedAt: Date
}

/** Rows per table in an analysis: enough to check the text, without 20-page tables. */
export const ANALYSIS_TABLE_ROWS = 15

interface Section {
  input: ReportInput
  chart: ChartGraphic | null
}

// Units are PDF points (1/72 inch). A4 = 595 × 842 pt.
const MARGIN = 48
const FOOTER_SPACE = 30
const GAP = 14

const COLOR = {
  text: PRINT_COLORS['--text'],
  secondary: PRINT_COLORS['--text-secondary'],
  muted: PRINT_COLORS['--text-muted'],
  rule: '#e3e3e0',
  zebra: '#f6f6f4',
  warning: { bg: '#fbf1d6', text: '#6f4c00' },
  info: { bg: '#eaf1fb', text: '#1d4f9c' },
}
const SERIES = Array.from({ length: 8 }, (_, i) => PRINT_COLORS[`--chart-${i + 1}`])

interface TextStyle {
  size: number
  bold?: boolean
  mono?: boolean
  color?: string
  /** Line height as a multiple of the font size. */
  leading?: number
}

/** One chart with its data and SQL. */
export function buildReport(input: ReportInput, chart: ChartGraphic | null): Promise<jsPDF> {
  return render({ title: input.question, generatedAt: input.generatedAt, databaseLabel: input.databaseLabel }, [{ input, chart }])
}

/** The agent's findings, followed by every step they are based on. */
export function buildAnalysisReport(a: AnalysisReportInput): Promise<jsPDF> {
  return render({ title: a.question, generatedAt: a.generatedAt, databaseLabel: a.databaseLabel, report: a.report }, a.sections)
}

async function render(
  cover: { title: string; generatedAt: Date; databaseLabel: string; report?: AnalysisReport },
  sections: Section[],
): Promise<jsPDF> {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  doc.setProperties({
    title: pdfSafe(cover.title),
    subject: 'Chart exported from AI Data Visualizer',
    creator: 'AI Data Visualizer',
  })

  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const contentWidth = pageWidth - 2 * MARGIN
  const bottom = pageHeight - MARGIN - FOOTER_SPACE
  let y = MARGIN

  const setStyle = ({ size, bold, mono, color = COLOR.text }: TextStyle) => {
    doc.setFont(mono ? 'courier' : 'helvetica', bold ? 'bold' : 'normal')
    doc.setFontSize(size)
    doc.setTextColor(color)
  }

  /** Room for `height` more points on this page, or start a new one. */
  const ensureSpace = (height: number) => {
    if (y + height > bottom) {
      doc.addPage()
      y = MARGIN
    }
  }

  /** Wrapped text that breaks across pages line by line. */
  const paragraph = (text: string, style: TextStyle, width = contentWidth, x = MARGIN) => {
    setStyle(style)
    const lineHeight = style.size * (style.leading ?? 1.35)
    for (const line of doc.splitTextToSize(pdfSafe(text), width) as string[]) {
      ensureSpace(lineHeight)
      doc.text(line, x, y, { baseline: 'top' })
      y += lineHeight
    }
  }

  const heading = (text: string) => {
    ensureSpace(60) // never leave a heading alone at the bottom of a page
    y += GAP
    paragraph(text, { size: 12, bold: true })
    y += 4
  }

  // ---- header ----
  setStyle({ size: 8, color: COLOR.muted })
  doc.text('AI Data Visualizer', MARGIN, y, { baseline: 'top' })
  doc.text(formatGeneratedAt(cover.generatedAt), pageWidth - MARGIN, y, { baseline: 'top', align: 'right' })
  y += 22

  if (cover.report) {
    paragraph(cover.title, { size: 17, bold: true, leading: 1.25 })
    y += 8
    paragraph(cover.report.headline, { size: 12, bold: true, leading: 1.4 })
    y += 6
    for (const f of cover.report.findings) {
      ensureSpace(16)
      setStyle({ size: 10.5 })
      doc.text('•', MARGIN, y, { baseline: 'top' })
      paragraph(f.text, { size: 10.5, leading: 1.45 }, contentWidth - 14, MARGIN + 14)
      y += 4
    }
    y += 4
    paragraph('Written by AI. Every number was checked against the query results in this report.', { size: 8.5, color: COLOR.muted })
    y += 10
  }

  const inAnalysis = cover.report !== undefined
  let current = sections[0]
  for (const [i, section] of sections.entries()) {
    current = section
    // Short sections share a page; a chart is never separated from its title and text.
    if (inAnalysis || i > 0) {
      const before = y
      ensureSpace(heightOf(section))
      if (y === before) y += 26
    }
    await drawSection()
  }
  if (inAnalysis) {
    doc.addPage()
    y = MARGIN
    paragraph('How the numbers were calculated', { size: 14, bold: true })
    y += 2
    paragraph('Every query is read-only.', { size: 9, color: COLOR.secondary })
    for (const section of sections) {
      heading(section.input.question)
      drawSql(section.input.result)
    }
  }
  drawFooters()
  return doc

  // ---------- one section ----------

  async function drawSection() {
    const { input, chart } = current
    paragraph(input.question, { size: inAnalysis ? 14 : 17, bold: true, leading: 1.25 })
    y += 3
    paragraph(input.subtitle, { size: 10, color: COLOR.secondary })
    y += 8

    // ---- notices (fan-out warnings, row limit) ----
    for (const notice of input.notices) {
      const colors = COLOR[notice.tone]
      setStyle({ size: 9, color: colors.text })
      const lines = doc.splitTextToSize(pdfSafe(notice.text), contentWidth - 20) as string[]
      const height = lines.length * 9 * 1.35 + 12
      ensureSpace(height)
      doc.setFillColor(colors.bg)
      doc.roundedRect(MARGIN, y, contentWidth, height, 4, 4, 'F')
      doc.text(lines, MARGIN + 10, y + 6, { baseline: 'top', lineHeightFactor: 1.35 })
      y += height + 6
    }
    y += 6

    // ---- the chart ----
    const { type, result } = input
    if (type === 'number') {
      drawBigNumbers()
    } else if (type !== 'table') {
      if (chart) await drawChart(chart)
      else paragraph("The chart couldn't be drawn for this PDF; the numbers are in the table below.", { size: 10, color: COLOR.secondary })
    }

    // ---- the answer in words ----
    if (input.explanation) {
      y += 10
      paragraph(input.explanation, { size: 11, leading: 1.5 })
    }

    // ---- data ----
    heading(type === 'table' ? 'Result' : 'Data')
    drawTable()

    // ---- SQL ----
    if (!inAnalysis) {
      heading('SQL')
      drawSql(result)
    }
  }

  // ---------- pieces ----------

  /** Roughly what a section needs up to its data table (at most one page). */
  function heightOf({ input, chart }: Section): number {
    const chartHeight = chart
      ? Math.min((contentWidth / EXPORT_WIDTH) * chart.height, bottom - MARGIN)
      : input.type === 'number'
        ? Math.ceil(input.spec.measures.length / 3) * 64
        : 60
    const notices = input.notices.length * 44
    const text = Math.ceil((input.explanation?.length ?? 0) / 85) * 17
    return Math.min(70 + notices + chartHeight + text + 80, bottom - MARGIN)
  }

  function drawSql(result: QueryResult) {
    paragraph(result.sql.text, { size: 8.5, mono: true, leading: 1.4 })
    const params = describeParams(result.sql.values)
    if (params.length) {
      y += 6
      paragraph('Parameters (sent separately from the SQL, never pasted into it):', { size: 8.5, color: COLOR.secondary })
      for (const p of params) paragraph(p, { size: 8.5, mono: true, leading: 1.4 })
    }
  }


  async function drawChart(graphic: ChartGraphic) {
    const { type, spec } = current.input
    // Same scale for every chart (720 px → page width); very tall bar charts shrink to one page.
    const maxHeight = bottom - MARGIN
    const scale = Math.min(contentWidth / EXPORT_WIDTH, maxHeight / graphic.height)
    const width = graphic.width * scale
    const height = graphic.height * scale
    ensureSpace(height)
    await graphic.draw(doc, { x: MARGIN, y, width, height })

    if (type === 'pie') {
      drawPieLegend(MARGIN + width + 16, y, height)
    }
    y += height + 4
    if (type !== 'pie' && spec.measures.length > 1) drawSeriesLegend()
  }

  /** Several measures → which color is which (the on-screen legend is HTML, not SVG). */
  function drawSeriesLegend() {
    const { spec } = current.input
    setStyle({ size: 9, color: COLOR.secondary })
    ensureSpace(14)
    let x = MARGIN
    spec.measures.forEach((m, i) => {
      const label = pdfSafe(describeMeasure(m))
      doc.setFillColor(SERIES[i % SERIES.length])
      doc.rect(x, y + 1.5, 8, 8, 'F')
      doc.text(label, x + 12, y, { baseline: 'top' })
      x += 12 + doc.getTextWidth(label) + 18
    })
    y += 16
  }

  /** Donut legend to the right of the chart: color, name, value, share. */
  function drawPieLegend(x: number, top: number, chartHeight: number) {
    const { spec, result } = current.input
    const measure = spec.measures[0]
    const values = result.rows.map((r) => Number(r[measure.name]) || 0)
    const total = values.reduce((a, b) => a + b, 0)
    const rowHeight = 18
    const right = MARGIN + contentWidth
    let rowY = top + Math.max(0, (chartHeight - result.rows.length * rowHeight) / 2)

    setStyle({ size: 10 })
    result.rows.forEach((row, i) => {
      doc.setFillColor(SERIES[i % SERIES.length])
      doc.rect(x, rowY + 2, 9, 9, 'F')
      doc.setTextColor(COLOR.text)
      const name = doc.splitTextToSize(pdfSafe(rowLabel(row, spec.labelColumns)), right - x - 120)[0] as string
      doc.text(name, x + 15, rowY, { baseline: 'top' })
      if (measure.role !== 'share') doc.text(formatNumber(row[measure.name]), right - 48, rowY, { baseline: 'top', align: 'right' })
      doc.setTextColor(COLOR.muted)
      const share = total > 0 ? `${((values[i] / total) * 100).toFixed(1)}%` : '—'
      doc.text(share, right, rowY, { baseline: 'top', align: 'right' })
      rowY += rowHeight
    })
  }

  /** One row of big values with a label under each, like the on-screen card. */
  function drawBigNumbers() {
    const { spec, result } = current.input
    const row = result.rows[0] ?? {}
    const columns = Math.min(spec.measures.length, 3)
    const cellWidth = contentWidth / columns
    spec.measures.forEach((m, i) => {
      if (i > 0 && i % columns === 0) y += 64
      ensureSpace(64)
      const x = MARGIN + (i % columns) * cellWidth
      const value = pdfSafe(formatMeasure(row[m.name], m))
      // Shrink long values so neighbours never touch.
      let size = 30
      setStyle({ size, bold: true })
      while (size > 14 && doc.getTextWidth(value) > cellWidth - 20) setStyle({ size: --size, bold: true })
      doc.text(value, x, y + (30 - size) / 2, { baseline: 'top' })
      setStyle({ size: 10, color: COLOR.secondary })
      doc.text(pdfSafe(describeMeasure(m)), x, y + 38, { baseline: 'top' })
    })
    y += 64
  }

  function drawTable() {
    const { result } = current.input
    const rows = !inAnalysis ? result.rows : result.rows.slice(0, ANALYSIS_TABLE_ROWS)
    const table = tableContent(result.columns, rows)
    const align = (i: number) => (table.numeric[i] ? 'right' : 'left')
    autoTable(doc, {
      head: [table.head],
      body: table.body,
      startY: y,
      margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: MARGIN + FOOTER_SPACE },
      theme: 'plain',
      styles: { font: 'helvetica', fontSize: 8.5, textColor: COLOR.text, cellPadding: { top: 4, bottom: 4, left: 6, right: 6 } },
      headStyles: { fontStyle: 'bold', textColor: COLOR.secondary, lineColor: COLOR.rule, lineWidth: { bottom: 0.75 } },
      alternateRowStyles: { fillColor: COLOR.zebra },
      showHead: 'everyPage',
      didParseCell: (data) => {
        data.cell.styles.halign = align(data.column.index)
      },
    })
    y = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y
    y += 4
    if (rows.length < result.rows.length) {
      y += 2
      paragraph(`First ${rows.length} of ${result.rowCount.toLocaleString('en-US')} rows.`, { size: 8.5, color: COLOR.muted })
    }
  }

  function drawFooters() {
    const pages = doc.getNumberOfPages()
    const tables = [...new Set(sections.flatMap((s) => s.input.sourceTables))]
    const models = [...new Set(sections.map((s) => s.input.result.llm.model))]
    const source = pdfSafe(`Source: ${tables.join(', ')} · ${cover.databaseLabel} · answered by ${models.join(', ')}`)
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page)
      const lineY = pageHeight - MARGIN - 12
      doc.setDrawColor(COLOR.rule)
      doc.setLineWidth(0.5)
      doc.line(MARGIN, lineY, pageWidth - MARGIN, lineY)
      setStyle({ size: 8, color: COLOR.muted })
      const pageLabel = `Page ${page} of ${pages}`
      const sourceText = doc.splitTextToSize(source, contentWidth - doc.getTextWidth(pageLabel) - 16)[0] as string
      doc.text(sourceText, MARGIN, lineY + 6, { baseline: 'top' })
      doc.text(pageLabel, pageWidth - MARGIN, lineY + 6, { baseline: 'top', align: 'right' })
    }
  }
}
