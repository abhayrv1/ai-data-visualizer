import { BarChart3, X } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import type { ConnectionStatus } from '../hooks/useConnectionStatus'
import './Sidebar.css'

interface SidebarProps {
  children?: ReactNode
  /** Status of the active database, shown in the footer. */
  status: ConnectionStatus
  /** Narrow screens only: the sidebar is a drawer that slides in. */
  open: boolean
  onClose: () => void
}

export function Sidebar({ children, status, open, onClose }: SidebarProps) {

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

const statusLabel: Record<ConnectionStatus, string> = {
  checking: 'Connecting…',
  online: 'Database connected',
  offline: 'Database not responding',
  closed: 'Connection closed',
}

const statusTitle: Record<ConnectionStatus, string> = {
  checking: 'Checking the database',
  online: 'The API is running and can reach this database',
  offline: 'The API or this database is not reachable',
  closed: 'The server closed this connection; connect again',
}
