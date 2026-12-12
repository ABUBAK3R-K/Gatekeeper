import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { mutate } from './api'
import { IssueKey, SecretDialog, type IssuedKey, type ScopeRoute } from './issue-key'
import type { Project } from './projects'
import { Action, Resource } from './ui'

type KeyMetadata = {id: string; prefix: string; routeIds: string[]; created_at: number | null;
  expires_at: number | null; revoked_at: number | null}

export function revokeScopedKey(id: string, csrf: string) {
  return mutate<void>('/api/keys/' + encodeURIComponent(id), 'DELETE', csrf)
}

function KeyTable({rows, routes, readOnly, revoke}: {
  rows: KeyMetadata[]; routes: ScopeRoute[]; readOnly: boolean; revoke: (key: KeyMetadata) => Promise<void>
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const next = Math.min(...rows.filter(row => row.revoked_at === null && row.expires_at !== null && row.expires_at > now)
      .map(row => row.expires_at!))
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1, next - Date.now())))
    return () => clearTimeout(timer)
  }, [rows, now])
  if (!rows.length) return <p>No keys on this page.</p>
  return <table><thead><tr><th>Key prefix</th><th>Routes</th><th>Created</th><th>Expires</th><th>Status</th>
    {!readOnly && <th>Action</th>}</tr></thead><tbody>{rows.map(row => {
    const expired = row.expires_at !== null && row.expires_at <= now
    const status = row.revoked_at !== null ? 'Revoked' : expired ? 'Expired' : 'Active'
    return <tr key={row.id}><td><code>gk_{row.prefix}_…</code></td><td>{row.routeIds.map(id => {
      const route = routes.find(item => item.id === id)
      return <div key={id}>{route ? route.method + ' ' + route.prefix : id}</div>
    })}</td><td>{row.created_at === null ? 'Unknown' : new Date(row.created_at).toLocaleString()}</td>
      <td>{row.expires_at === null ? 'No expiry' : new Date(row.expires_at).toLocaleString()}</td>
      <td>{status}</td>{!readOnly && <td>{status === 'Active' && <Action label="Revoke" run={async () => {
        if (window.confirm('Revoke gk_' + row.prefix + '_…? Clients using this key will lose access.')) await revoke(row)
      }}/>}</td>}</tr>
  })}</tbody></table>
}

export function Keys({project, csrf}: {project: Project; csrf: string}) {
  const base = '/api/projects/' + encodeURIComponent(project.id)
  const [issued, setIssued] = useState<IssuedKey | null>(null)
  const [revision, setRevision] = useState(0)
  const [cursors, setCursors] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const forget = () => flushSync(() => setIssued(null))
    window.addEventListener('pagehide', forget)
    return () => window.removeEventListener('pagehide', forget)
  }, [])
  const after = cursors.at(-1)
  const archived = project.status === 'archived'
  return <><h1>API keys</h1>{issued && <SecretDialog issued={issued} dismiss={() => setIssued(null)}/>}
    <Resource<ScopeRoute[]> path={base + '/routes'}>{routes => <>
      {notice && <p role="status">{notice}</p>}
      <section><h2>Project keys</h2><Resource<KeyMetadata[]> key={revision} path={base + '/keys' + (after ? '?after=' + encodeURIComponent(after) : '')}>{(rows, refresh) => <>
        <KeyTable rows={rows} routes={routes} readOnly={archived} revoke={async row => {
          await revokeScopedKey(row.id, csrf)
          setNotice('Revoked gk_' + row.prefix + '_…')
          refresh()
        }}/>
        <div className="toolbar">{after && <button onClick={() => setCursors(cursors.slice(0,-1))}>Previous keys</button>}
          {rows.length === 50 && <button onClick={() => setCursors([...cursors, rows[49]!.id])}>Next keys</button>}</div>
      </>}</Resource></section>
      {!archived && <IssueKey key={revision} base={base} csrf={csrf} routes={routes} onIssue={key => {
        setIssued(key)
        setNotice('Issued gk_' + key.prefix + '_…')
        setCursors([])
        setRevision(n => n + 1)
      }}/>}
    </>}</Resource></>
}
