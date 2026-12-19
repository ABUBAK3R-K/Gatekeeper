import { routeMethods } from '../../../packages/core/src/route-methods.ts'
import { useState } from 'react'
import { mutate } from './api'
import { ConfigForm, configPath } from './config-form'
import type { Project } from './projects'
import { UpstreamPages, type Upstream } from './upstreams'

type ExistingRoute = {method: string; prefix: string}

export async function registerRoute(base: string, csrf: string, fields: FormData, upstreamIds: string[], routes: ExistingRoute[]) {
  const method = fields.get('method')
  const prefix = configPath(fields, 'prefix')
  if (routes.some(route => route.prefix === prefix && route.method === method)) {
    throw new Error('A route with this method and prefix already exists.')
  }
  if (upstreamIds.length < 1 || upstreamIds.length > 3) throw new Error('Select one to three upstreams.')
  return mutate<{id: string}>(base + '/routes', 'POST', csrf, {method, prefix, upstreamIds, enabled: fields.has('enabled')})
}

export function CreateRoute({project, csrf, routes, onCreated}: {
  project: Project; csrf: string; routes: ExistingRoute[]; onCreated: () => void
}) {
  const base = '/api/projects/' + encodeURIComponent(project.id)
  const [prefix, setPrefix] = useState('/')
  const [method, setMethod] = useState('GET')
  const [selected, setSelected] = useState<Upstream[]>([])
  return <section><h2>Create route</h2><ConfigForm label="Create route" save={async fields => {
    await registerRoute(base, csrf, fields, selected.map(row => row.id), routes)
    onCreated()
  }}>
    <label>Method<select name="method" value={method} onChange={e => setMethod(e.target.value)}>
      {routeMethods.map(value => <option key={value}>{value}</option>)}
    </select></label>
    <label>Route prefix<input name="prefix" value={prefix} onChange={e => setPrefix(e.target.value)} maxLength={512} required/></label>
    <fieldset><legend>Upstreams ({selected.length}/3 selected)</legend>
      <UpstreamPages base={base + '/upstreams'}>{rows => <>
        {rows.filter(row => row.enabled).map(row => {
          const checked = selected.some(item => item.id === row.id)
          return <label className="choice" key={row.id}><input type="checkbox" checked={checked}
            disabled={!checked && selected.length >= 3} onChange={() => setSelected(checked ?
              selected.filter(item => item.id !== row.id) : [...selected, row])}/>
            {row.approved_origin_id} · {row.base_path} · {row.id}</label>
        })}
        {!rows.some(row => row.enabled) && <p>No enabled upstreams on this page. <a href={'/app/' + encodeURIComponent(project.id) + '/upstreams'}>Register an upstream</a></p>}
      </>}</UpstreamPages>
    </fieldset>
    <label className="choice"><input type="checkbox" name="enabled" defaultChecked/>Enable this route</label>
    <p>Gateway path <code>{method} /g/{project.slug}{prefix}</code></p>
  </ConfigForm></section>
}
