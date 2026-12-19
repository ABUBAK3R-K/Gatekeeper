import { HTTPException } from 'hono/http-exception'
import { isConfigPath } from '../../../packages/core/src/config-path.ts'
import { playgroundPostBody, type PlaygroundResult } from '../../../packages/core/src/playground.ts'
import type { Env } from './auth.ts'

const previewLimit = 8192
async function preview(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) return {body:'',truncated:false}
  const cancel = () => { void reader.cancel().catch(() => {}) }
  if (signal.aborted) cancel()
  signal.addEventListener('abort',cancel,{once:true})
  const bytes = new Uint8Array(previewLimit)
  let used = 0
  try {
    while (true) {
      const {done,value} = await reader.read()
      if (done) return {body:new TextDecoder().decode(bytes.subarray(0,used)),truncated:false}
      const copied = Math.min(value.length,previewLimit-used)
      bytes.set(value.subarray(0,copied),used)
      used += copied
      if (copied < value.length) {
        void reader.cancel().catch(() => {})
        return {body:new TextDecoder().decode(bytes),truncated:true}
      }
    }
  } finally {
    signal.removeEventListener('abort',cancel)
    reader.releaseLock()
  }
}

export async function runPlayground(env: Env['Bindings'], projectId: string, routeId: string,
  owner: string, authorization?: string): Promise<PlaygroundResult> {
  const route = await env.DB.prepare(`SELECT p.slug,r.prefix,r.method FROM routes r
    JOIN projects p ON p.id=r.project_id WHERE p.owner_id=? AND p.id=? AND r.id=?
    AND p.status='active' AND r.enabled=1`).bind(owner,projectId,routeId)
    .first<{slug:string; prefix:string; method:string}>()
  if (!route || route.slug === 'demo' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(route.slug)
    || !isConfigPath(route.prefix) || !['GET','POST'].includes(route.method)) throw new HTTPException(404)

  // Reserve before calling the binding so failed and concurrent attempts count.
  const reserved = await env.DB.prepare(`INSERT INTO playground_usage(project_id,utc_day,runs) VALUES (?,?,1)
    ON CONFLICT(project_id) DO UPDATE SET utc_day=excluded.utc_day,
      runs=CASE WHEN excluded.utc_day>utc_day THEN 1 ELSE runs+1 END
    WHERE excluded.utc_day>utc_day OR (excluded.utc_day=utc_day AND runs<100) RETURNING runs`)
    .bind(projectId,Math.floor(Date.now()/86400000)).first()
  if (!reserved) throw new HTTPException(429)
  const path = '/g/' + route.slug + route.prefix
  const headers = new Headers()
  if (authorization) headers.set('Authorization',authorization)
  if (route.method === 'POST') headers.set('Content-Type','application/json')
  const started = Date.now()
  const signal = AbortSignal.timeout(8000)
  const run = async () => {
    const response = await env.GATEWAY.fetch(new Request('https://gateway.internal' + path, {
      method:route.method, headers, redirect:'manual', signal,
      ...(route.method === 'POST' ? {body:playgroundPostBody} : {})
    }))
    const exposed: Record<string,string> = {}
    for (const name of ['content-type','x-request-id','x-gatekeeper-cache','retry-after']) {
      const value = response.headers.get(name)
      if (value !== null) exposed[name] = value
    }
    const content = await preview(response,signal)
    return {method:route.method,path,status:response.status,elapsedMs:Date.now()-started,headers:exposed,...content}
  }
  let expire: (() => void) | undefined
  try {
    const deadline = new Promise<never>((_,reject) => {
      expire = () => reject(new HTTPException(504))
      signal.addEventListener('abort',expire,{once:true})
    })
    return await Promise.race([run(),deadline])
  } catch {
    throw new HTTPException(signal.aborted ? 504 : 502)
  } finally { if (expire) signal.removeEventListener('abort',expire) }
}
