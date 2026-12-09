import { ChartBar, ChartLine, ChartPie, ChartScatter, Hash, Table2, type LucideIcon } from 'lucide-react'
import type { ChartType } from '../charts/selectChart'
import './ChartTypeSwitcher.css'

const META: Record<ChartType, { label: string; Icon: LucideIcon }> = {
  bar: { label: 'Bar chart', Icon: ChartBar },
  line: { label: 'Line chart', Icon: ChartLine },
  pie: { label: 'Pie chart', Icon: ChartPie },
  scatter: { label: 'Scatter plot', Icon: ChartScatter },
  number: { label: 'Big number', Icon: Hash },
  table: { label: 'Table', Icon: Table2 },
}

interface ChartTypeSwitcherProps {
  /** Only the types that make sense for this result (from selectChart). */
  available: ChartType[]
  value: ChartType
  /** The automatic choice, marked so the user knows what "default" was. */
  auto: ChartType
  autoReason: string
  onChange: (type: ChartType) => void
}

/**
 * Segmented control, like Metabase's visualization picker. Types that would be
 * meaningless for this result (a line without a date, a pie with negatives) are
 * not offered at all, so every option produces a sensible chart.
 */
export function ChartTypeSwitcher({ available, value, auto, autoReason, onChange }: ChartTypeSwitcherProps) {
  if (available.length < 2) return null

  return (
    <div className="switcher" role="radiogroup" aria-label="Chart type">
      {available.map((type) => {
        const { label, Icon } = META[type]
        const isAuto = type === auto
        return (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={value === type}
            className={`switcher__option${value === type ? ' switcher__option--active' : ''}`}
            title={isAuto ? `${label} (automatic): ${autoReason}` : label}
            onClick={() => onChange(type)}
          >
            <Icon size={16} aria-hidden="true" />
            <span className="sr-only">{label}</span>
            {isAuto && <span className="switcher__auto">Auto</span>}
          </button>
        )
      })}
    </div>
  )
}
