import type { OutputColumn, Row } from '../api/types'
import { formatValue, humanize } from '../charts/format'
import './DataTable.css'

interface DataTableProps {
  columns: OutputColumn[]
  rows: Row[]
}

export function DataTable({ columns, rows }: DataTableProps) {
  if (rows.length === 0) {
    return <p className="data-table__empty">No rows matched this question.</p>
  }

  return (
    <div className="data-table">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.name} className={c.category === 'number' ? 'num' : undefined} scope="col">
                {humanize(c.name)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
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
