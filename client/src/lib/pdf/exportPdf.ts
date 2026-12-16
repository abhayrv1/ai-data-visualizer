import { svg2pdf } from 'svg2pdf.js'
import { buildReport, type ChartGraphic, type ReportInput } from './buildReport'
import { renderChartSvg } from './chartSvg'
import { pdfFileName } from './reportContent'

/**
 * Builds the PDF for a result and hands it to the browser as a download.
 * Loaded on demand (jsPDF and friends are ~400 kB), so the page itself stays light.
 * Everything happens in the browser: the data never goes to a PDF service.
 */
export async function exportPdf(input: ReportInput): Promise<void> {
  const svg =
    input.type === 'table' || input.type === 'number'
      ? null
      : await renderChartSvg(input.type, input.spec, input.result.rows)
  const doc = await buildReport(input, svg && vectorGraphic(svg))
  doc.save(pdfFileName(input.question, input.generatedAt))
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
