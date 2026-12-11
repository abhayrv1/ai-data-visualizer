import { Check, ChevronsUpDown, Database, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PublicConnection } from '../api/types'
import './ConnectionPicker.css'

interface ConnectionPickerProps {
  connections: PublicConnection[]
  active: PublicConnection
  onSelect: (id: string) => void
  onRemove: (id: string) => void
  onConnectNew: () => void
}

/** Which database questions go to: a button that opens a short list. */
export function ConnectionPicker({ connections, active, onSelect, onRemove, onConnectNew }: ConnectionPickerProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  // Close on outside click and Escape.
  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="picker" ref={root}>
      <button
        type="button"
        className="picker__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={active.label}
      >
        <Database size={15} aria-hidden="true" />
        <span className="picker__current">
          <span className="picker__caption">Database</span>
          <span className="picker__label">{active.kind === 'demo' ? active.label : active.database}</span>
        </span>
        <ChevronsUpDown size={14} aria-hidden="true" className="picker__chevron" />
      </button>

      {open && (
        <div className="picker__menu">
          <ul role="listbox" aria-label="Databases">
            {connections.map((c) => {
              const selected = c.id === active.id
              return (
                <li key={c.id} className={`picker__option${selected ? ' picker__option--selected' : ''}`}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="picker__choose"
                    onClick={() => {
                      onSelect(c.id)
                      setOpen(false)
                    }}
                  >
                    <span className="picker__check" aria-hidden="true">
                      {selected && <Check size={14} />}
                    </span>
                    <span className="picker__text">
                      <span className="picker__name">{c.kind === 'demo' ? c.label : c.database}</span>
                      <span className="picker__detail">{c.kind === 'demo' ? 'Read-only demo' : c.label}</span>
                    </span>
                  </button>
                  {c.kind === 'user' && (
                    <button
                      type="button"
                      className="picker__remove"
                      aria-label={`Disconnect ${c.label}`}
                      title="Disconnect"
                      onClick={() => onRemove(c.id)}
                    >
                      <X size={13} />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
          <button
            type="button"
            className="picker__connect"
            onClick={() => {
              setOpen(false)
              onConnectNew()
            }}
          >
            <Plus size={14} aria-hidden="true" /> Connect a database
          </button>
        </div>
      )}
    </div>
  )
}
