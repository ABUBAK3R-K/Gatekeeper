import { useEffect, useRef, useState } from 'react'
import { mutate } from './api'
import { ConfigForm } from './config-form'

export type ScopeRoute = { id: string; method: string; prefix: string; enabled: number }
export type IssuedKey = { id: string; prefix: string; secret: string }

export async function issueScopedKey(base: string, csrf: string, fields: FormData) {
  const routeIds = fields.getAll('route').map(String)
  if (routeIds.length < 1 || routeIds.length > 10) throw new Error('Select one to ten routes.')
  const expiry = fields.get('expiry')
  const expiresAt = expiry ? new Date(String(expiry)).getTime() : null
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) {
    throw new Error('Choose a future expiry in your local time.')
  }
  try {
    return await mutate<IssuedKey>(base + '/keys', 'POST', csrf, {routeIds, expiresAt})
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('The response was interrupted. Reload the key list and check for a new key before issuing another. Revoke any new key whose secret you did not receive.')
    }
    throw error
  }
}

export function IssueKey({base, csrf, routes, onIssue}: {
  base: string; csrf: string; routes: ScopeRoute[]; onIssue: (issued: IssuedKey) => void
}) {
  return <section><h2>Issue a key</h2>{routes.length ? <ConfigForm label="Issue key" save={async fields => {
    const issued = await issueScopedKey(base, csrf, fields)
    onIssue(issued)
  }}><fieldset><legend>Route scope</legend>{routes.map(route =>
    <label className="choice" key={route.id}><input type="checkbox" name="route" value={route.id}/>
      {route.method} {route.prefix}{route.enabled ? '' : ' (disabled)'}</label>
  )}</fieldset><label>Expiry (optional, local time)<input type="datetime-local" name="expiry"/></label>
  </ConfigForm> : <p>Create a route before issuing a scoped key.</p>}</section>
}

export function SecretDialog({issued, dismiss}: {issued: IssuedKey; dismiss: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={dialog} aria-labelledby="secret-title" onClose={dismiss}>
    <h2 id="secret-title">Save your API key</h2>
    <p>This is the only time the full key is shown. Store it before closing.</p>
    <label>Issued key<input readOnly value={issued.secret} autoComplete="off" spellCheck={false} onFocus={e => e.target.select()}/></label>
    <div className="toolbar"><button onClick={async () => {
      try { await navigator.clipboard.writeText(issued.secret); setNotice('Key copied.') }
      catch { setNotice('Select the key and copy it manually.') }
    }}>Copy key</button><button onClick={() => dialog.current?.close()}>Close</button></div>
    <p role="status">{notice}</p>
  </dialog>
}
