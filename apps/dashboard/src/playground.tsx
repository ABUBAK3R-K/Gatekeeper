import { useEffect, useRef, useState } from 'react'
import { playgroundPostBody, type PlaygroundResult } from '../../../packages/core/src/playground'
import type { Project } from './projects'
import { request } from './api'
import { Resource } from './ui'

export function sendDemoRequest(projectId: string, routeId: string, key: string, csrf: string) {
  return request<PlaygroundResult>('/api/projects/' + encodeURIComponent(projectId) + '/playground', {
    method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,
      ...(key ? {Authorization:'Bearer ' + key} : {})}, body:JSON.stringify({routeId})
  })
}

function ResponsePanel({result}: {result: PlaygroundResult}) {
  let body = result.body
  if (!result.truncated && result.headers['content-type']?.includes('application/json')) {
    try { body = JSON.stringify(JSON.parse(body), null, 2) } catch { /* Display the received text. */ }
  }
  return <section><h2>Gateway response</h2><p><code>{result.method} {result.path}</code></p>
    <p>HTTP {result.status} · {result.elapsedMs} ms from the management Worker</p>
    <dl>{Object.entries(result.headers).map(([name,value]) =>
      <div key={name}><dt><code>{name}</code></dt><dd>{value}</dd></div>)}</dl>
    <h3>Response body</h3>{body ? <pre>{body}</pre> : <p>Empty response body.</p>}
    {result.truncated && <p>Showing the first 8 KiB.</p>}</section>
}

type Route = {id:string; prefix:string; method:string; enabled:number}
function RequestPanel({project, routes, csrf}: {project: Project; routes: Route[]; csrf: string}) {
  const [selected, setSelected] = useState(routes[0]?.id)
  const [result, setResult] = useState<PlaygroundResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const credential = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const forget = () => { if (credential.current) credential.current.value = '' }
    window.addEventListener('pagehide',forget)
    return () => window.removeEventListener('pagehide',forget)
  }, [])
  const route = routes.find(item => item.id === selected)
  if (!route) return <p>Enable a GET or POST route to send a demo request.</p>
  return <><section><h2>Send a demo request</h2><p>Each send uses the route’s live policies and counts toward the project’s 100 daily playground requests (UTC).</p>
    <form className="config-form" onSubmit={async event => {
      event.preventDefault()
      if (busy) return
      setBusy(true)
      setResult(undefined)
      setError('')
      try { setResult(await sendDemoRequest(project.id,route.id,credential.current?.value.trim() ?? '',csrf)) }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not run the request.') }
      finally { setBusy(false) }
    }}><fieldset disabled={busy}><label>Demo route<select value={selected} onChange={e => {
      setSelected(e.target.value); setResult(undefined); setError('')
    }}>{routes.map(item => <option key={item.id} value={item.id}>{item.method} /g/{project.slug}{item.prefix}</option>)}</select></label>
    <label>Scoped API key (optional)<input ref={credential} type="password" autoComplete="off" spellCheck={false}/></label>
    {route.method === 'POST' && <p>Request body <code>{playgroundPostBody}</code></p>}
    <button>{busy ? 'Sending…' : 'Send request'}</button></fieldset></form>
    {error && <p role="alert">{error}</p>}</section>
    {result && <ResponsePanel result={result}/>}</>
}

export function Playground({project, csrf}: {project: Project; csrf: string}) {
  return <><h1>Request playground</h1>{project.status === 'archived' ? <p>This project is archived.</p> :
    <Resource<Route[]> path={'/api/projects/' + encodeURIComponent(project.id) + '/routes'}>{routes =>
      <RequestPanel project={project} csrf={csrf} routes={routes.filter(route =>
        route.enabled && (route.method === 'GET' || route.method === 'POST'))}/>
    }</Resource>}</>
}
