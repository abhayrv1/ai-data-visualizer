import { svg2pdf } from 'svg2pdf.js'
import type { AnalysisReport, AnalysisStep, QueryResult } from '../../api/types'
import { selectChart } from '../../charts/selectChart'
import { explanationFor, limitNotice, resultSubtitle, sourceTables } from '../resultText'
import { buildAnalysisReport, buildReport, type AnalysisReportInput, type ChartGraphic, type ReportInput } from './buildReport'
import { renderChartSvg } from './chartSvg'
import { pdfFileName } from './reportContent'

/**
 * Builds the PDF for a result and hands it to the browser as a download.
 * Loaded on demand (jsPDF and friends are ~400 kB), so the page itself stays light.
 * Everything happens in the browser: the data never goes to a PDF service.
 */
export async function exportPdf(input: ReportInput): Promise<void> {
  const doc = await buildReport(input, await chartFor(input))
  doc.save(pdfFileName(input.question, input.generatedAt))
}

/** The agent's whole analysis as one PDF: findings first, then every step. */
export async function exportAnalysisPdf(analysis: {
  question: string
  report: AnalysisReport
  steps: AnalysisStep[]
  databaseLabel: string
  generatedAt: Date
}): Promise<void> {
  const { question, report, steps, databaseLabel, generatedAt } = analysis
  const sections: AnalysisReportInput['sections'] = []
  for (const [i, step] of steps.entries()) {
    if (!step.ok) continue
    const input = reportInput(step.question, step.result, databaseLabel, generatedAt, explanationFor(report, i + 1))
    sections.push({ input, chart: await chartFor(input) })
  }
  const doc = await buildAnalysisReport({ question, report, sections, databaseLabel, generatedAt })
  doc.save(pdfFileName(question, generatedAt))
}

/** Everything the PDF needs about one result, with the automatic chart type. */
export function reportInput(
  question: string,
  result: QueryResult,
  databaseLabel: string,
  generatedAt: Date,
  explanation?: string,
): ReportInput {
  const spec = selectChart(result.columns, result.rows, { groupsOverlap: result.warnings.length > 0 })
  return {
    question,
    subtitle: resultSubtitle(spec, result),
    explanation,
    notices: [
      ...result.warnings.map((text) => ({ tone: 'warning' as const, text })),
      ...(result.limitReached ? [{ tone: 'info' as const, text: limitNotice(result.rowCount) }] : []),
    ],
    type: spec.type,
    spec,
    result,
    databaseLabel,
    sourceTables: sourceTables(result),
    generatedAt,
  }
}

async function chartFor({ type, spec, result }: ReportInput): Promise<ChartGraphic | null> {
  if (type === 'table' || type === 'number') return null
  const svg = await renderChartSvg(type, spec, result.rows)
  return svg && vectorGraphic(svg)
}

/** svg2pdf turns SVG shapes and text into PDF vector drawing commands. */
export function vectorGraphic(svg: SVGSVGElement): ChartGraphic {
  return {
    width: svg.width.baseVal.value,
    height: svg.height.baseVal.value,
    async draw(doc, box) {
      // svg2pdf reads computed styles, so the copy is attached (out of sight) while it draws.
      svg.style.position = 'fixed'
      svg.style.left = '-10000px'
      document.body.appendChild(svg)
      try {
        await svg2pdf(svg, doc, box)
      } finally {
        svg.remove()
      }
    },
  }
}
