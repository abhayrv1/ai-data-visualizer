import type { OutputColumn, Row } from '../../api/types'
import { columnLabel, formatValue } from '../../charts/format'

/*
 * The text parts of the PDF report, as plain functions (no DOM, no jsPDF) so
 * they can be unit-tested. Layout lives in buildReport.ts.
 */

/**
 * "Which rating has the most films?" on 16 Dec 2026 →
 * "which-rating-has-the-most-films-2026-12-16.pdf". Safe on every OS.
 */
export function pdfFileName(question: string, date: Date): string {
  const slug = question
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // é → e
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')
  return `${slug || 'chart'}-${isoDay(date)}.pdf`
}

function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "16 Dec 2026, 14:05" in the reader's own time zone (it's when *they* exported it). */
export function formatGeneratedAt(date: Date): string {
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** The data table: readable headers, formatted cells, numbers right-aligned. */
export function tableContent(columns: OutputColumn[], rows: Row[]) {
  return {
    head: columns.map((c) => pdfSafe(columnLabel(c))),
    body: rows.map((row) => columns.map((c) => pdfSafe(formatValue(row[c.name], c)))),
    numeric: columns.map((c) => c.category === 'number'),
  }
}

/**
 * The query's parameter values as SQL-looking text, e.g. `$1 = 'PG'`, so the
 * reader sees what filled each placeholder. Display only — never executed.
 */
export function describeParams(values: unknown[]): string[] {
  return values.map((v, i) => `$${i + 1} = ${sqlLiteral(v)}`)
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (Array.isArray(value)) return `[${value.map(sqlLiteral).join(', ')}]`
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return `'${String(value).replace(/'/g, "''")}'`
}

/*
 * jsPDF's built-in fonts (Helvetica, Courier) only cover the Windows-1252
 * character set. Anything else would print as garbage, so: keep what the font
 * has, fall back to the unaccented letter (ő → o), otherwise "?".
 * Embedding a Unicode font would fix this at ~300 kB+ per font.
 */
const CP1252_EXTRAS = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ')

function printable(ch: string): boolean {
  const code = ch.codePointAt(0)!
  return (
    ch === '\n' ||
    ch === '\t' ||
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0xa0 && code <= 0xff) ||
    CP1252_EXTRAS.has(ch)
  )
}

export function pdfSafe(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFC')) {
    if (printable(ch)) {
      out += ch
      continue
    }
    const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '')
    out += base && [...base].every(printable) ? base : '?'
  }
  return out
}
