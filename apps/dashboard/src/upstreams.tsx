import { useState, type ReactNode } from 'react'
import { mutate } from './api'
import { ConfigForm, configPath } from './config-form'
import type { Project } from './projects'
import { Resource } from './ui'

type Origin = {id: string; service_binding: string}
export type Upstream = {id: string; approved_origin_id: string; base_path: string; enabled: number; timeout_ms: number}

export function UpstreamPages({base, children}: {base: string; children: (rows: Upstream[]) => ReactNode}) {
  const [cursors, setCursors] = useState<string[]>([])
  const after = cursors.at(-1)
  return <Resource<Upstream[]> path={base + (after ? '?after=' + encodeURIComponent(after) : '')}>{rows =>
    <>{children(rows)}<div className="toolbar">
      {after && <button type="button" onClick={() => setCursors(cursors.slice(0,-1))}>Previous upstreams</button>}
      {rows.length === 50 && <button type="button" onClick={() => setCursors([...cursors, rows[49]!.id])}>Next upstreams</button>}
    </div></>
  }</Resource>
}

export async function registerUpstream(base: string, csrf: string, fields: FormData) {
  return mutate<{id: string}>(base, 'POST', csrf, {
    approvedOriginId: fields.get('origin'), basePath: configPath(fields, 'basePath'),
    timeoutMs: Number(fields.get('timeout')), enabled: true
  })
}

export function Upstreams({project, csrf}: {project: Project; csrf: string}) {
  const [registered, setRegistered] = useState('')
  const base = '/api/projects/' + encodeURIComponent(project.id) + '/upstreams'
  return <><h1>Upstreams</h1>{registered && <p role="status">Upstream registered. <a href={'/app/' + encodeURIComponent(project.id) + '/routes'}>Create a route</a></p>}
    <section><h2>Registered upstreams</h2><UpstreamPages key={registered} base={base}>{rows => rows.length ?
      <table><thead><tr><th>Approved origin</th><th>Base path</th><th>Timeout</th><th>Status</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td>{row.approved_origin_id}</td><td><code>{row.base_path}</code></td>
          <td>{row.timeout_ms} ms</td><td>{row.enabled ? 'Enabled' : 'Disabled'}</td></tr>)}</tbody></table> :
      <p>No upstreams on this page.</p>}</UpstreamPages></section>
    {project.status === 'active' && <section><h2>Register upstream</h2><Resource<Origin[]> path="/api/approved-origins">{origins =>
      origins.length ? <ConfigForm key={registered} label="Register upstream" save={async fields => {
        const created = await registerUpstream(base, csrf, fields)
        setRegistered(created.id)
      }}><label>Approved origin<select name="origin" required>{origins.map(origin =>
        <option key={origin.id} value={origin.id}>{origin.service_binding} · {origin.id}</option>)}</select></label>
        <label>Base path<input name="basePath" defaultValue="/" required maxLength={512}/></label>
        <label>Timeout (ms)<input name="timeout" type="number" min={500} max={5000} defaultValue={3000} required/></label>
      </ConfigForm> : <p>No operator-approved origins are available.</p>
    }</Resource></section>}</>
}
