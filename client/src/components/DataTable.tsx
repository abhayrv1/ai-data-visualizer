import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { OutputColumn, Row } from '../api/types'
import { columnLabel, formatValue } from '../charts/format'
import './DataTable.css'

interface DataTableProps {
  columns: OutputColumn[]
  rows: Row[]
}

type Sort = { column: string; direction: 'asc' | 'desc' } | null

/** Click a header to sort ascending, again for descending, a third time to reset. */
export function DataTable({ columns, rows }: DataTableProps) {
  const [sort, setSort] = useState<Sort>(null)

  const sorted = useMemo(() => {
    if (!sort) return rows
    const factor = sort.direction === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => factor * compare(a[sort.column], b[sort.column]))
  }, [rows, sort])

  const toggle = (column: string) =>
    setSort((s) =>
      s?.column !== column ? { column, direction: 'asc' } : s.direction === 'asc' ? { column, direction: 'desc' } : null,
    )

  if (rows.length === 0) {
    return <p className="data-table__empty">No rows matched this question.</p>
  }

  return (
    <div className="data-table" tabIndex={0} aria-label="Result rows">
      <table>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.column === c.name
              const SortIcon = !active ? ChevronsUpDown : sort.direction === 'asc' ? ArrowUp : ArrowDown
              return (
                <th
                  key={c.name}
                  scope="col"
                  className={c.category === 'number' ? 'num' : undefined}
                  aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                >
                  <button type="button" className="data-table__sort" onClick={() => toggle(c.name)}>
                    {columnLabel(c)}
                    <SortIcon size={12} aria-hidden="true" className={active ? '' : 'data-table__sort-idle'} />
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.name} className={c.category === 'number' ? 'num' : undefined}>
                  {formatValue(row[c.name], c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Nulls last; numbers numerically; everything else as text, "file2" before "file10". */
function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' })
}
