import { useState, type ReactNode } from 'react'
import { isConfigPath } from '../../../packages/core/src/config-path'

export function ConfigForm({label, save, children}: {
  label: string; save: (fields: FormData) => Promise<void>; children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <form className="config-form" onSubmit={async event => {
    event.preventDefault()
    if (busy) return
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try { await save(fields) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the configuration.') }
    finally { setBusy(false) }
  }}>
    <fieldset disabled={busy}>{children}<button>{busy ? 'Saving…' : label}</button></fieldset>
    {error && <p role="alert">{error}</p>}
  </form>
}

export function configPath(fields: FormData, name: string): string {
  const path = fields.get(name)
  if (typeof path !== 'string' || !isConfigPath(path)) {
    throw new Error('Enter / or a path such as /products. Use letters, numbers, dots, hyphens, underscores or tildes in each segment. Dot segments are invalid.')
  }
  return path
}
