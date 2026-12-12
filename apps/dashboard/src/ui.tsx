import { useEffect, useState, type ReactNode } from 'react'
import { request } from './api'

export function Resource<T>({ path, children }: {path: string; children: (data: T, refresh: () => void) => ReactNode}) {
  const [revision, reload] = useState(0)
  const [result, setResult] = useState<{path: string; revision: number; value?: T; error?: string}>()
  useEffect(() => {
    const controller = new AbortController()
    request<T>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setResult({path, revision, value})
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({path, revision, error: error.message})
    })
    return () => controller.abort()
  }, [path, revision])
  const refresh = () => reload(n => n + 1)
  if (result?.path !== path || result.revision !== revision) return <p role="status">Loading…</p>
  if (result.error) return <div role="alert">{result.error} <button onClick={refresh}>Retry</button></div>
  return <>{children(result.value as T, refresh)}</>
}

export function Action({ label, run, disabled = false }: {label: string; run: () => Promise<unknown>; disabled?: boolean}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <><button disabled={disabled || busy} onClick={async () => {
    setBusy(true)
    setError('')
    try { await run() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }}>{busy ? 'Saving…' : label}</button>{error && <span role="alert">{error}</span>}</>
}
