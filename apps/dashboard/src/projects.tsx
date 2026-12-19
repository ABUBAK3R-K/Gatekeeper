import { useState } from 'react'
import { mutate } from './api'
import { Resource, Action } from './ui'
import { CreateRoute } from './create-route'

export type Project = { id: string; slug: string; status: 'active' | 'archived' }
export function Projects({ csrf }: {csrf: string}) {
  const [slug, setSlug] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <><h1>Projects</h1><Resource<Project[]> path="/api/projects">{projects =>
    <section><h2>Your projects</h2>{projects.length ? projects.map(project =>
      <p key={project.id}><a href={'/app/' + encodeURIComponent(project.id) + '/overview'}>{project.slug}</a> · {project.status}</p>
    ) : <p>Create your first project to configure a gateway.</p>}</section>
  }</Resource><section><h2>Create project</h2><form onSubmit={async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const project = await mutate<{id: string}>('/api/projects', 'POST', csrf, {slug})
      location.assign('/app/' + encodeURIComponent(project.id) + '/overview')
    } catch (e) { setError((e as Error).message); setBusy(false) }
  }}><label>Project slug<input value={slug} required pattern="[a-z0-9][a-z0-9\-]*" maxLength={63}
    onChange={e => setSlug(e.target.value)} placeholder="my-gateway" /></label>
    <button disabled={busy}>{busy ? 'Creating…' : 'Create project'}</button></form>{error && <p role="alert">{error}</p>}</section></>
}

type Route = {id: string; method: string; prefix: string; enabled: number; config_version: number; upstreamIds: string[]}
export function Routes({project, csrf}: {project: Project; csrf: string}) {
  const [created, setCreated] = useState(false)
  return <><h1>Routes</h1>{created && <p role="status">Route created.</p>}<Resource<Route[]> path={'/api/projects/' + encodeURIComponent(project.id) + '/routes'}>{(routes, refresh) =>
    <><section><h2>Configured routes</h2>{routes.length ? <table><thead><tr>
      <th>Route</th><th>Upstreams</th><th>Status</th><th>Version</th><th>Action</th></tr></thead><tbody>{routes.map(route =>
      <tr key={route.id}><td><code>{route.method} {route.prefix}</code></td>
      <td><details><summary>{route.upstreamIds.length} linked</summary>{route.upstreamIds.map(id => <div key={id}><code>{id}</code></div>)}</details></td>
      <td>{route.enabled ? 'Enabled' : 'Disabled'}</td>
      <td>{route.config_version}</td><td><Action disabled={project.status === 'archived'} label={route.enabled ? 'Disable' : 'Enable'}
        run={async () => {
          await mutate('/api/routes/' + encodeURIComponent(route.id), 'PATCH', csrf, {enabled: !route.enabled})
          refresh()
        }}/></td></tr>)}</tbody></table> : <p>No routes configured.</p>}</section>
      {project.status === 'active' && <CreateRoute project={project} csrf={csrf} routes={routes}
        onCreated={() => { setCreated(true); refresh() }}/>}</>
  }</Resource></>
}
