import { BarChart3, X } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { useConnectionStatus } from '../hooks/useConnectionStatus'
import './Sidebar.css'

interface SidebarProps {
  children?: ReactNode
  /** Narrow screens only: the sidebar is a drawer that slides in. */
  open: boolean
  onClose: () => void
}

export function Sidebar({ children, open, onClose }: SidebarProps) {
  const status = useConnectionStatus()

  // Escape closes the drawer.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <>
      <div className={`sidebar-backdrop${open ? ' sidebar-backdrop--open' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside className={`sidebar${open ? ' sidebar--open' : ''}`} id="sidebar">
        <div className="sidebar__brand">
          <span className="sidebar__logo" aria-hidden="true">
            <BarChart3 size={16} strokeWidth={2.25} />
          </span>
          <span>Data Visualizer</span>
          <button type="button" className="sidebar__close" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        <div className="sidebar__body">{children}</div>

        <div className="sidebar__footer" title={statusTitle[status]}>
          <span className={`status-dot status-dot--${status}`} aria-hidden="true" />
          <span>{statusLabel[status]}</span>
        </div>
      </aside>
    </>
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
