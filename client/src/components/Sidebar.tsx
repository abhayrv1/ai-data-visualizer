import { BarChart3 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useConnectionStatus } from '../hooks/useConnectionStatus'
import './Sidebar.css'

interface SidebarProps {
  children?: ReactNode
}

export function Sidebar({ children }: SidebarProps) {
  const status = useConnectionStatus()

  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <span className="sidebar__logo" aria-hidden="true">
          <BarChart3 size={16} strokeWidth={2.25} />
        </span>
        <span>Data Visualizer</span>
      </div>

      <div className="sidebar__body">{children}</div>

      <div className="sidebar__footer" title={statusTitle[status]}>
        <span className={`status-dot status-dot--${status}`} aria-hidden="true" />
        <span>{statusLabel[status]}</span>
      </div>
    </aside>
  )
}

const statusLabel = {
  checking: 'Connecting…',
  online: 'Database connected',
  offline: 'Server offline',
} as const

const statusTitle = {
  checking: 'Checking the API and database',
  online: 'The API is running and can reach PostgreSQL',
  offline: 'The API or the database is not reachable',
} as const
