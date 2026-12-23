import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { OutputColumn, Row } from '../api/types'
import { describeMeasure, formatCompact, formatDate, formatMeasure, formatNumber, formatValue, rowLabel } from './format'
import { isIdLike, type ChartSpec, type ChartType } from './selectChart'
import './ChartView.css'

/*
 * Datawrapper-style charts: light grid lines, no chart borders, one color for a
 * single series, a muted palette for several, values formatted for reading.
 * Colors are CSS variables, so dark mode needs no code here.
 */
const SERIES_COLORS = Array.from({ length: 8 }, (_, i) => `var(--chart-${i + 1})`)

const AXIS_TICK = { fill: 'var(--chart-axis)', fontSize: 12 }
const TOOLTIP_PROPS = {
  contentStyle: {
    background: 'var(--surface)',
    border: '1px solid var(--border-strong)',
    borderRadius: 8,
    fontSize: 13,
    color: 'var(--text)',
  },
  labelStyle: { color: 'var(--text)', fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: 'var(--text-secondary)', padding: 0 },
  cursor: { fill: 'var(--surface-hover)' },
  itemSorter: () => 0, // same order as the bars, not alphabetical
}

interface ChartViewProps {
  type: Exclude<ChartType, 'table'>
  spec: ChartSpec
  rows: Row[]
  /**
   * Drawn off-screen for the PDF: no animation (the snapshot would catch bars
   * half-grown) and no tooltips.
   */
  forExport?: boolean
}

interface ViewProps {
  spec: ChartSpec
  rows: Row[]
  animate: boolean
}

interface Datum {
  label: string
  [measure: string]: unknown
}

export function ChartView({ type, spec, rows, forExport = false }: ChartViewProps) {
  const animate = !forExport
  switch (type) {
    case 'bar':
      return <BarView spec={spec} rows={rows} animate={animate} />
    case 'line':
      return <LineView spec={spec} rows={rows} animate={animate} />
    case 'pie':
      return <PieView spec={spec} rows={rows} animate={animate} />
    case 'scatter':
      return <ScatterView spec={spec} rows={rows} animate={animate} />
    case 'number':
      return <NumberView spec={spec} rows={rows} />
  }
}

function toData(spec: ChartSpec, rows: Row[], labelColumns: OutputColumn[] = spec.labelColumns): Datum[] {
  return rows.map((row) => {
    const datum: Datum = { label: rowLabel(row, labelColumns) }
    for (const m of spec.measures) datum[m.name] = row[m.name]
    return datum
  })
}

function SeriesLegend({ spec }: { spec: ChartSpec }) {
  if (spec.measures.length < 2) return null
  // itemSorter null: same order as the bars (the default is alphabetical)
  return <Legend itemSorter={null} wrapperStyle={{ fontSize: 13, color: 'var(--text-secondary)' }} formatter={(v) => <span style={{ color: 'var(--text-secondary)' }}>{v}</span>} />
}

const tooltipValue = (value: unknown, name: unknown): [string, string] => [formatNumber(value), String(name)]

// ---------- bar ----------

function BarView({ spec, rows, animate }: ViewProps) {
  // Ordered x axes (dates, years) read left → right as columns; categories read
  // best as horizontal bars with the label on the left, like Datawrapper.
  const ordered = Boolean(spec.time) || spec.dimensions.some((d) => d.category === 'number' && !isIdLike(d))

  if (ordered) {
    const x = spec.time ?? spec.labelColumns[0]
    const data = toData(spec, rows, [x]).map((d, i) => ({ ...d, label: formatValue(rows[i][x.name], x) }))
    return (
      <ResponsiveContainer width="100%" height={320}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--chart-grid)' }} minTickGap={12} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={formatCompact} width={48} />
          {animate && <Tooltip {...TOOLTIP_PROPS} formatter={tooltipValue} />}
          <SeriesLegend spec={spec} />
          {spec.measures.map((m, i) => (
            <Bar key={m.name} dataKey={m.name} name={describeMeasure(m)} fill={SERIES_COLORS[i]} radius={[2, 2, 0, 0]} maxBarSize={48} isAnimationActive={animate} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    )
  }

  const data = toData(spec, rows)
  const perRow = spec.measures.length > 1 ? 18 * spec.measures.length + 10 : 30
  const height = Math.min(Math.max(data.length * perRow + 40, 160), 1600)
  const longest = Math.max(...data.map((d) => d.label.length))
  // ~7.5px per character at 12px (capitals are wide), plus room for the tick gap
  const labelWidth = Math.min(Math.max(longest * 7.5 + 16, 60), 220)

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }} barCategoryGap={6}>
        <CartesianGrid horizontal={false} stroke="var(--chart-grid)" />
        <XAxis type="number" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={formatCompact} />
        <YAxis
          type="category"
          dataKey="label"
          width={labelWidth}
          tick={{ ...AXIS_TICK, fill: 'var(--text-secondary)' }}
          tickLine={false}
          axisLine={{ stroke: 'var(--chart-grid)' }}
          interval={0}
        />
        {animate && <Tooltip {...TOOLTIP_PROPS} formatter={tooltipValue} />}
        <SeriesLegend spec={spec} />
        {spec.measures.map((m, i) => (
          <Bar key={m.name} dataKey={m.name} name={describeMeasure(m)} fill={SERIES_COLORS[i]} radius={[0, 2, 2, 0]} maxBarSize={22} isAnimationActive={animate} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  )
}

// ---------- line ----------

function LineView({ spec, rows, animate }: ViewProps) {
  const x = spec.time ?? spec.dimensions.find((d) => d.category === 'number') ?? spec.labelColumns[0]
  // Time must run left → right even if the question sorted differently.
  const sorted = [...rows].sort((a, b) => String(a[x.name]).localeCompare(String(b[x.name]), 'en', { numeric: true }))
  const data = sorted.map((row) => {
    const datum: Datum = { label: x.category === 'datetime' ? formatDate(row[x.name], x.bucket) : formatValue(row[x.name], x) }
    for (const m of spec.measures) datum[m.name] = row[m.name]
    return datum
  })
  const showDots = data.length <= 24

  return (
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: 'var(--chart-grid)' }} minTickGap={24} />
        <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={formatCompact} width={48} />
        {animate && <Tooltip {...TOOLTIP_PROPS} cursor={{ stroke: 'var(--border-strong)' }} formatter={tooltipValue} />}
        <SeriesLegend spec={spec} />
        {spec.measures.map((m, i) => (
          <Line
            key={m.name}
            type="linear"
            dataKey={m.name}
            name={describeMeasure(m)}
            stroke={SERIES_COLORS[i]}
            strokeWidth={2}
            dot={showDots ? { r: 3, fill: SERIES_COLORS[i], strokeWidth: 0 } : false}
            activeDot={{ r: 4 }}
            isAnimationActive={animate}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )
}

// ---------- pie (donut) ----------

function PieView({ spec, rows, animate }: ViewProps) {
  const measure = spec.measures[0]
  const data = toData(spec, rows)
  const total = data.reduce((acc, d) => acc + (Number(d[measure.name]) || 0), 0)

  return (
    <div className="pie">
      <ResponsiveContainer width="100%" height={280}>
        <PieChart>
          <Pie
            data={data}
            dataKey={measure.name}
            nameKey="label"
            innerRadius="55%"
            outerRadius="85%"
            paddingAngle={1}
            stroke="var(--surface)"
            strokeWidth={2}
            isAnimationActive={false}
          >
            {data.map((d, i) => (
              <Cell key={d.label} fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
            ))}
          </Pie>
          {animate && <Tooltip {...TOOLTIP_PROPS} formatter={(v, name) => [measure.role === 'share' ? percent(Number(v), total) : `${formatNumber(v)} (${percent(Number(v), total)})`, String(name)]} />}
        </PieChart>
      </ResponsiveContainer>
      <ul className="pie__legend">
        {data.map((d, i) => (
          <li key={d.label}>
            <span className="pie__swatch" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
            <span className="pie__name">{d.label}</span>
            {/* A share is its own percentage; don't print it twice. */}
            <span className="pie__value">{measure.role === 'share' ? '' : formatNumber(d[measure.name])}</span>
            <span className="pie__share">{percent(Number(d[measure.name]), total)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function percent(value: number, total: number): string {
  return total > 0 ? `${((value / total) * 100).toFixed(1)}%` : '—'
}

// ---------- scatter ----------

function ScatterView({ spec, rows, animate }: ViewProps) {
  const numeric = [...spec.dimensions.filter((d) => d.category === 'number' && !isIdLike(d)), ...spec.measures]
  const [x, y] = numeric
  const label = spec.labelColumns.filter((c) => c.category !== 'number')

  const data = rows.map((row) => ({
    x: row[x.name],
    y: row[y.name],
    label: label.length ? rowLabel(row, label) : '',
  }))

  return (
    <ResponsiveContainer width="100%" height={340}>
      <ScatterChart margin={{ top: 8, right: 16, bottom: 16, left: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" />
        <XAxis
          type="number"
          dataKey="x"
          name={describeMeasure(x)}
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={{ stroke: 'var(--chart-grid)' }}
          tickFormatter={formatCompact}
          label={{ value: describeMeasure(x), position: 'insideBottom', offset: -10, fill: 'var(--text-muted)', fontSize: 12 }}
        />
        <YAxis
          type="number"
          dataKey="y"
          name={describeMeasure(y)}
          tick={AXIS_TICK}
          tickLine={false}
          axisLine={false}
          tickFormatter={formatCompact}
          width={48}
        />
        {animate && <Tooltip {...TOOLTIP_PROPS} cursor={{ strokeDasharray: '3 3' }} formatter={tooltipValue} />}
        <Scatter data={data} fill={SERIES_COLORS[0]} fillOpacity={0.7} isAnimationActive={animate} />
      </ScatterChart>
    </ResponsiveContainer>
  )
}

// ---------- single number ----------

function NumberView({ spec, rows }: { spec: ChartSpec; rows: Row[] }) {
  const row = rows[0] ?? {}
  return (
    <div className="big-numbers">
      {spec.measures.map((m) => (
        <div key={m.name} className="big-number">
          <span className="big-number__value">{formatMeasure(row[m.name], m)}</span>
          <span className="big-number__label">{describeMeasure(m)}</span>
        </div>
      ))}
    </div>
  )
}
