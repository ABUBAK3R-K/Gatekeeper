import { useState } from 'react'
import type { RoutePolicies } from '../../../packages/core/src/route-policies'
import { mutate } from './api'
import { PolicyForm, saveRoutePolicy, type PolicyKind } from './policy-form'
import type { Project } from './projects'
import { Resource, Action } from './ui'

type RouteOption = {id: string; method: string; prefix: string}
const names = {rate:'Rate limit', cache:'Cache', circuit:'Circuit breaker'} as const
const kinds: PolicyKind[] = ['rate','cache','circuit']

function Editor({route, kind, csrf, archived}: {route: RouteOption; kind: PolicyKind; csrf: string; archived: boolean}) {
  const [notice, setNotice] = useState('')
  if (kind === 'cache' && route.method !== 'GET') {
    return <section><h2>Cache</h2><p>Only GET routes support shared caching. {route.method} always bypasses the cache.</p></section>
  }
  const path = '/api/routes/' + encodeURIComponent(route.id)
  return <section><h2>{names[kind]}</h2>{notice && <p role="status">{notice}</p>}
    <Resource<RoutePolicies> path={path + '/policies'}>{(data, refresh) => <>
      <p>Configuration version {data.configVersion}{archived && ' · Archived project (read only)'}</p>
      <PolicyForm kind={kind} data={data} readOnly={archived} save={async fields => {
        await saveRoutePolicy(route.id,kind,fields,csrf)
        setNotice(names[kind] + ' policy saved.')
        refresh()
      }}/>
      {kind === 'cache' && !archived && <><p>Invalidation gives the route a new cache version. Earlier entries expire at their original TTL.</p>
        <Action label="Invalidate cached responses" run={async () => {
          await mutate(path + '/invalidate-cache','POST',csrf)
          setNotice('Cache version advanced.')
          refresh()
        }}/></>}
    </>}</Resource></section>
}

export function Policies({project, csrf}: {project: Project; csrf: string}) {
  const [selected, setSelected] = useState('')
  const [kind, setKind] = useState<PolicyKind>('rate')
  return <><h1>Route policies</h1><Resource<RouteOption[]> path={'/api/projects/' + encodeURIComponent(project.id) + '/routes'}>{routes => {
    const route = routes.find(item => item.id === selected) ?? routes[0]
    if (!route) return <section><p>No routes configured.</p>{project.status === 'active' &&
      <a href={'/app/' + encodeURIComponent(project.id) + '/routes'}>Create a route</a>}</section>
    return <><div className="toolbar"><label>Route<select value={route.id} onChange={event => setSelected(event.target.value)}>
      {routes.map(item => <option key={item.id} value={item.id}>{item.method} {item.prefix}</option>)}
    </select></label></div><div className="toolbar" role="group" aria-label="Policy type">{kinds.map(item =>
      <button key={item} aria-pressed={kind === item} onClick={() => setKind(item)}>{names[item]}</button>
    )}</div><Editor key={route.id + kind} route={route} kind={kind} csrf={csrf} archived={project.status === 'archived'}/></>
  }}</Resource></>
}
