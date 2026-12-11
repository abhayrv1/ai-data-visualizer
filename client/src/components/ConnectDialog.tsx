import { CircleCheck, LoaderCircle, Lock, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createConnection, testConnection, type AppError } from '../api/client'
import type { ConnectionInput, ConnectionSummary, PublicConnection, SslMode } from '../api/types'
import { Notice } from './Notice'
import './ConnectDialog.css'

interface ConnectDialogProps {
  onClose: () => void
  onConnected: (connection: PublicConnection, summary: ConnectionSummary) => void
}

type Mode = 'fields' | 'url'

interface Fields {
  host: string
  port: string
  database: string
  user: string
  password: string
  ssl: SslMode
  schema: string
  connectionString: string
}

const EMPTY: Fields = {
  host: 'localhost',
  port: '5432',
  database: '',
  user: '',
  password: '',
  ssl: 'auto',
  schema: 'public',
  connectionString: '',
}

const SSL_LABELS: Record<SslMode, string> = {
  auto: 'Auto (off for localhost, on otherwise)',
  disable: 'Off',
  require: 'Require (encrypt)',
  'verify-full': 'Verify certificate',
}

/**
 * "Connect a database": form fields or a pasted connection string. Test first or
 * connect straight away; both show what was found (tables, warnings) or a readable
 * reason it failed. The password lives only in this form until it's sent, and is
 * cleared once the connection is made.
 */
export function ConnectDialog({ onClose, onConnected }: ConnectDialogProps) {
  const [mode, setMode] = useState<Mode>('fields')
  const [fields, setFields] = useState<Fields>(EMPTY)
  const [busy, setBusy] = useState<'test' | 'connect' | null>(null)
  const [tested, setTested] = useState<ConnectionSummary | null>(null)
  const [error, setError] = useState<AppError | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const firstField = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)

  useEffect(() => {
    firstField.current?.focus()
  }, [mode])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const set = (key: keyof Fields) => (value: string) => {
    setFields((f) => ({ ...f, [key]: value }))
    setTested(null) // details changed: an earlier test no longer applies
    setError(null)
    setHint(null)
  }

  /** Build the request body, or return a hint about what's missing. */
  const build = (): ConnectionInput | string => {
    if (mode === 'url') {
      const url = fields.connectionString.trim()
      if (!url) return 'Paste a connection string, like postgres://user:password@host:5432/database.'
      if (!/^postgres(ql)?:\/\//i.test(url)) return 'The connection string should start with postgres:// or postgresql://.'
      return { connectionString: url, ssl: fields.ssl, schema: fields.schema.trim() || 'public' }
    }
    if (!fields.host.trim() || !fields.database.trim() || !fields.user.trim()) {
      return 'Fill in host, database and user.'
    }
    const port = Number(fields.port || 5432)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Port must be a number between 1 and 65535.'
    return {
      host: fields.host.trim(),
      port,
      database: fields.database.trim(),
      user: fields.user.trim(),
      password: fields.password,
      ssl: fields.ssl,
      schema: fields.schema.trim() || 'public',
    }
  }

  const run = async (action: 'test' | 'connect') => {
    const input = build()
    if (typeof input === 'string') {
      setHint(input)
      return
    }
    setBusy(action)
    setError(null)
    setHint(null)

    if (action === 'test') {
      const outcome = await testConnection(input)
      setBusy(null)
      if (outcome.ok) setTested(outcome.result)
      else setError(outcome.error)
      return
    }

    const outcome = await createConnection(input)
    setBusy(null)
    if (outcome.ok) {
      setFields(EMPTY) // don't keep the password around in memory
      onConnected(outcome.result.connection, outcome.result.summary)
    } else {
      setError(outcome.error)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run('connect')
  }

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="connect-title">
        <header className="dialog__header">
          <h2 id="connect-title">Connect a database</h2>
          <button type="button" className="dialog__close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="dialog__tabs" role="tablist" aria-label="How to connect">
          {(['fields', 'url'] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className={mode === m ? 'is-active' : undefined}
              onClick={() => {
                setMode(m)
                setTested(null)
                setError(null)
                setHint(null)
              }}
            >
              {m === 'fields' ? 'Details' : 'Connection string'}
            </button>
          ))}
        </div>

        <form className="dialog__form" onSubmit={submit} autoComplete="off">
          {mode === 'fields' ? (
            <div className="dialog__grid">
              <label className="field field--wide">
                <span>Host</span>
                <input
                  ref={(el) => {
                    firstField.current = el
                  }}
                  value={fields.host}
                  onChange={(e) => set('host')(e.target.value)}
                  placeholder="db.example.com"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span>Port</span>
                <input value={fields.port} onChange={(e) => set('port')(e.target.value)} inputMode="numeric" placeholder="5432" />
              </label>
              <label className="field">
                <span>Database</span>
                <input value={fields.database} onChange={(e) => set('database')(e.target.value)} placeholder="shop" spellCheck={false} />
              </label>
              <label className="field">
                <span>User</span>
                <input
                  value={fields.user}
                  onChange={(e) => set('user')(e.target.value)}
                  placeholder="readonly_user"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  value={fields.password}
                  onChange={(e) => set('password')(e.target.value)}
                  autoComplete="new-password"
                />
              </label>
            </div>
          ) : (
            <label className="field">
              <span>Connection string</span>
              <textarea
                ref={(el) => {
                  firstField.current = el
                }}
                rows={3}
                value={fields.connectionString}
                onChange={(e) => set('connectionString')(e.target.value)}
                placeholder="postgresql://user:password@ep-example.eu-central-1.aws.neon.tech/shop?sslmode=require"
                spellCheck={false}
              />
              <small>From Neon, Supabase, Railway or your own server.</small>
            </label>
          )}

          <div className="dialog__grid">
            <label className="field">
              <span>SSL</span>
              <select value={fields.ssl} onChange={(e) => set('ssl')(e.target.value)}>
                {(Object.keys(SSL_LABELS) as SslMode[]).map((m) => (
                  <option key={m} value={m}>
                    {SSL_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Schema</span>
              <input value={fields.schema} onChange={(e) => set('schema')(e.target.value)} placeholder="public" spellCheck={false} />
            </label>
          </div>

          <p className="dialog__privacy">
            <Lock size={13} aria-hidden="true" />
            Your password is kept on the server only for this session: never saved to disk or sent back to the browser.
            Every query runs read-only.
          </p>

          {hint && <Notice tone="warning">{hint}</Notice>}
          {error && <Notice tone="danger">{error.message}</Notice>}
          {tested && (
            <div className="dialog__tested">
              <p>
                <CircleCheck size={16} aria-hidden="true" /> Connected to <strong>{tested.database}</strong> · PostgreSQL{' '}
                {tested.serverVersion} · {tested.tableCount} {tested.tableCount === 1 ? 'table' : 'tables'}
                {tested.viewCount > 0 && `, ${tested.viewCount} views`} · {tested.relationshipCount} relationships
              </p>
              {tested.warnings.map((w) => (
                <Notice key={w} tone="warning">
                  {w}
                </Notice>
              ))}
            </div>
          )}

          <footer className="dialog__actions">
            <button type="button" className="button" onClick={() => void run('test')}>
              {busy === 'test' && <LoaderCircle size={14} className="spin" aria-hidden="true" />}
              Test connection
            </button>
            <button type="submit" className="button button--primary">
              {busy === 'connect' && <LoaderCircle size={14} className="spin" aria-hidden="true" />}
              Connect
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}
