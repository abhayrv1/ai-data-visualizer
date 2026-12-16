import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Row } from '../../api/types'
import { ChartView } from '../../charts/ChartView'
import type { ChartSpec, ChartType } from '../../charts/selectChart'

/*
 * Recharts draws SVG, and SVG can go into a PDF as vector graphics (sharp at
 * any zoom, text stays text) instead of a screenshot. To get a print-ready SVG
 * we draw the chart once more, off-screen:
 *
 *  - at a fixed width, so a PDF made on a phone looks like one made on a laptop;
 *  - without animation, so the bars are full height when we copy them;
 *  - then swap the theme's CSS variables (`var(--chart-1)`) for fixed light
 *    colors, because the PDF has no stylesheet and paper is white even when
 *    the app is in dark mode.
 */

/** Width the chart is drawn at; the PDF scales it to the page. */
export const EXPORT_WIDTH = 720

/** Light-theme values of the tokens charts use (index.css), flattened to solid colors. */
export const PRINT_COLORS: Record<string, string> = {
  '--chart-1': '#2f6fd6',
  '--chart-2': '#1d9e75',
  '--chart-3': '#d0841f',
  '--chart-4': '#d85a30',
  '--chart-5': '#7f77dd',
  '--chart-6': '#d4537e',
  '--chart-7': '#6b8e23',
  '--chart-8': '#888780',
  '--chart-grid': '#ececea',
  '--chart-axis': '#8a8984',
  '--surface': '#ffffff',
  '--text': '#1d1d1b',
  '--text-secondary': '#5b5a56',
  '--text-muted': '#8a8984',
  '--border-strong': '#d1d1d1',
}

/** "var(--chart-1)" → "#2f6fd6"; unknown variables use their fallback or black. */
export function resolveCssVars(value: string): string {
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name: string, fallback?: string) => {
    return PRINT_COLORS[name] ?? fallback?.trim() ?? '#000000'
  })
}

/**
 * Draws the chart off-screen and returns a standalone copy of its SVG, or null
 * for chart types that aren't SVG (big numbers, tables) or if drawing failed.
 */
export async function renderChartSvg(
  type: Exclude<ChartType, 'table' | 'number'>,
  spec: ChartSpec,
  rows: Row[],
): Promise<SVGSVGElement | null> {
  const host = document.createElement('div')
  // In the layout (so ResponsiveContainer can measure it) but out of sight.
  Object.assign(host.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${EXPORT_WIDTH}px`,
    pointerEvents: 'none',
  })
  host.setAttribute('aria-hidden', 'true')
  document.body.appendChild(host)

  const root = createRoot(host)
  try {
    root.render(createElement(ChartView, { type, spec, rows, forExport: true }))
    const svg = await waitFor(() => {
      // The plot itself; legend icons are small svgs elsewhere in the wrapper.
      const el = host.querySelector<SVGSVGElement>('.recharts-wrapper > svg')
      return el && el.width.baseVal.value > 0 && el.querySelector('.recharts-layer') ? el : null
    })
    if (!svg) return null
    await nextFrame() // let Recharts finish the frame it measured in
    return printableCopy(svg)
  } finally {
    root.unmount()
    host.remove()
  }
}

function printableCopy(svg: SVGSVGElement): SVGSVGElement {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const width = svg.width.baseVal.value
  const height = svg.height.baseVal.value
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  copy.setAttribute('viewBox', `0 0 ${width} ${height}`)
  // Recharts gets its font from our CSS; the PDF only knows its own fonts.
  copy.setAttribute('font-family', 'helvetica')
  copy.removeAttribute('style')

  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      if (attr.value.includes('var(')) el.setAttribute(attr.name, resolveCssVars(attr.value))
    }
  }
  return copy
}

// Animation frames pause in background tabs; the timeout keeps export moving there.
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 50)
    requestAnimationFrame(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function waitFor<T>(check: () => T | null, timeoutMs = 3000): Promise<T | null> {
  const end = performance.now() + timeoutMs
  while (performance.now() < end) {
    const found = check()
    if (found) return found
    await nextFrame()
  }
  return null
}
