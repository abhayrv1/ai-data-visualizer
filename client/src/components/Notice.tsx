import { CircleAlert, Info, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import './Notice.css'

export type NoticeTone = 'info' | 'warning' | 'danger'

const ICONS = { info: Info, warning: TriangleAlert, danger: CircleAlert }

interface NoticeProps {
  tone: NoticeTone
  children: ReactNode
}

/** A small tinted note: warnings about numbers, row limits, hints. */
export function Notice({ tone, children }: NoticeProps) {
  const Icon = ICONS[tone]
  return (
    <div className={`notice notice--${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
      <Icon size={16} aria-hidden="true" className="notice__icon" />
      <div className="notice__body">{children}</div>
    </div>
  )
}
