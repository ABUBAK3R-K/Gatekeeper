import { isRouteMethod, routeMethods } from '../../../packages/core/src/route-methods.ts'
import { defaultCircuit } from '../../../packages/core/src/route-policies.ts'
import { Hono } from 'hono'
import { authorizeKey, type Database } from './keys.ts'
import { lookupRoute } from './route-store.ts'
import { filteredHeaders, forwardDemo, GatewayError, readBody } from './forward.ts'
import { cacheEntry, cached, clientResponse, remember } from './cache.ts'
import type { Ticket } from './policy-state.ts'
import { decodePath } from './match-route.ts'
import { emitRequest, type AnalyticsQueue, type EventContext } from './telemetry.ts'
export { ProjectPolicyState } from './policy-state.ts'

export interface Bindings {
  DB: Database
  ANALYTICS_QUEUE?: AnalyticsQueue
  POLICY_STATE: {
    idFromName(projectId: string): unknown
    get(id: unknown): { fetch(request: Request): Promise<Response> }
  }
  DEMO: { fetch(request: Request): Promise<Response> }
}

const gateway = new Hono<{ Bindings: Bindings; Variables: { requestId: string; analytics?:EventContext } }>()
gateway.use('*', async (c, next) => {
  const started = Date.now()
  c.set('requestId', crypto.randomUUID())
  c.header('X-Request-Id', c.get('requestId'))
  c.header('Cache-Control', 'no-store')
  await next()
  const analytics = c.get('analytics')
  if (analytics && c.env.ANALYTICS_QUEUE) {
    try {
      c.executionCtx.waitUntil(emitRequest(c.env,analytics,c.get('requestId'),started,c.res).catch(() => {}))
    } catch { /* Response delivery is independent of background task registration. */ }
  }
})

function failure(status: number, code: string, message: string, requestId: string) {
  return Response.json({ error: { code, message, requestId } }, {
    status, headers: { 'X-Request-Id': requestId, 'Cache-Control': 'no-store', 'X-Gatekeeper-Cache':'BYPASS' },
  })
}

gateway.get('/health', c => c.json({ status: 'ok' }))

gateway.all('/g/demo/products', async c => {
  const id = c.get('requestId')
  if (new URL(c.req.url).pathname !== '/g/demo/products') {
    return failure(404, 'NOT_FOUND', 'Route unavailable.', id)
  }
  // Hono can dispatch HEAD through a GET handler. Check the original method.
  if (c.req.raw.method !== 'GET') {
    const denied = failure(405, 'METHOD_NOT_ALLOWED', 'Use GET.', id)
    denied.headers.set('Allow', 'GET')
    return denied
  }
  let route
  try {
    route = await c.env.DB.prepare(
      'SELECT binding FROM demo_routes WHERE project_slug = ? AND method = ? AND path = ? AND enabled = 1',
    ).bind('demo', 'GET', '/products').first<{ binding: string }>()
  } catch {
    return failure(503, 'CONFIG_UNAVAILABLE', 'Route configuration unavailable.', id)
  }
  if (route?.binding !== 'DEMO') {
    return failure(404, 'NOT_FOUND', 'Route unavailable.', id)
  }
  const timeout = AbortSignal.timeout(3000)
  try {
    const response = await c.env.DEMO.fetch(new Request('https://demo.internal/products', {
      redirect: 'manual', signal: timeout,
    }))
    if (response.status !== 200) {
      await response.body?.cancel()
      return failure(502, 'UPSTREAM_ERROR', 'Demo origin unavailable.', id)
    }
    return new Response(response.body, { headers: { 'Content-Type': 'application/json', 'X-Request-Id': id, 'Cache-Control': 'no-store' } })
  } catch {
    return timeout.aborted
      ? failure(504, 'UPSTREAM_TIMEOUT', 'Demo origin timed out.', id)
      : failure(502, 'UPSTREAM_ERROR', 'Demo origin unavailable.', id)
  }
})

gateway.all('/g/:slug/*', async c => {
  const request = c.req.raw
  const id = c.get('requestId')
  const slug = c.req.param('slug')
  const pathname = new URL(request.url).pathname
  if (slug === 'demo' || !/^[a-z0-9-]+$/.test(slug) || !pathname.startsWith('/g/' + slug + '/')) {
    return failure(404, 'NOT_FOUND', 'Route unavailable.', id)
  }
  const path = pathname.slice(3 + slug.length)
  if (decodePath(path) === null) return failure(400, 'INVALID_PATH', 'Invalid request path.', id)
  if (!isRouteMethod(request.method)) {
    const denied = failure(405, 'METHOD_NOT_ALLOWED', 'Unsupported gateway method.', id)
    denied.headers.set('allow', routeMethods.join(', '))
    return denied
  }
  try {
    const db = c.env.DB
    const route = await lookupRoute(db, slug, request.method, path)
    if (!route) return failure(404, 'NOT_FOUND', 'Route unavailable.', id)
    const auth = await authorizeKey(db, request.headers.get('authorization'), route)
    if (auth === 401) return failure(401, 'UNAUTHORIZED', 'Valid API key required.', id)
    if (auth === 403) return failure(403, 'FORBIDDEN', 'Key does not permit this route.', id)
    const analytics:EventContext = {projectId:route.projectId,routeId:route.id,method:request.method,source:'gateway'}
    c.set('analytics',analytics)
    const body = await readBody(request)
    const ns = c.env.POLICY_STATE
    const coordinator = ns.get(ns.idFromName(route.projectId))
    async function policyCall(operation:string,payload:unknown) {
      const response = await coordinator.fetch(new Request('https://policy.internal/'+operation,{
        method:'POST',body:JSON.stringify(payload),
      }))
      if (!response.ok) throw new GatewayError(503,'POLICY_UNAVAILABLE','Policy coordinator unavailable.')
      return response
    }
    try {
      const response = await policyCall('admit',auth)
      const decision = await response.json() as {allowed:boolean; retryAfterSeconds:number | null}
      if (decision.allowed === false) {
        // A frozen test bucket can only recover on reconfiguration. Advise a daily recheck.
        const wait = decision.retryAfterSeconds === null ? 86400 : decision.retryAfterSeconds
        if (!Number.isSafeInteger(wait) || wait < 1) throw new Error('Invalid admission result')
        const denied = failure(429,'RATE_LIMITED','Request limit reached.',id)
        denied.headers.set('Retry-After',String(wait))
        return denied
      }
      if (decision.allowed !== true) throw new Error('Invalid admission result')
    } catch {
      return failure(503,'POLICY_UNAVAILABLE','Admission service unavailable.',id)
    }
    const candidates = (await db.prepare(`
      SELECT u.id,u.base_path,u.timeout_ms,
        CASE WHEN cp.enabled=1 AND cp.public_contract=1 THEN cp.ttl_s END AS ttl,
        coalesce(b.threshold,?) AS threshold,coalesce(b.cooldown_ms,?) AS cooldownMs,
        coalesce(b.probe_timeout_ms,?) AS probeTimeoutMs FROM route_upstreams l
      JOIN routes r ON r.id=l.route_id AND r.project_id=l.project_id
      LEFT JOIN cache_policies cp ON cp.route_id=r.id AND cp.project_id=r.project_id
      LEFT JOIN circuit_policies b ON b.route_id=r.id AND b.project_id=r.project_id
      JOIN upstreams u ON u.project_id = l.project_id AND u.id = l.upstream_id
      JOIN approved_origins o ON o.id = u.approved_origin_id
      WHERE l.project_id = ? AND l.route_id = ? AND r.config_version=? AND r.enabled=1 AND u.enabled = 1
        AND o.operator_enabled = 1 AND o.service_binding = 'DEMO'
      ORDER BY u.id LIMIT 3
    `).bind(defaultCircuit.threshold,defaultCircuit.cooldownMs,defaultCircuit.probeTimeoutMs,
      route.projectId,route.id,route.configVersion).all<{
      id:string; base_path:string; timeout_ms:number; ttl:number|null; threshold:number; cooldownMs:number; probeTimeoutMs:number
    }>()).results
    const config = candidates[0]
    if (!config) return failure(503, 'ORIGIN_UNAVAILABLE', 'Approved origin unavailable.', id)
    const slot = await cacheEntry(request,route,config.ttl,JSON.stringify(candidates.map(o => [o.id,o.base_path])))
    const hit = await cached(slot)
    if (hit) {
      analytics.source = 'cache'
      return clientResponse(hit,hit.headers,id,'HIT')
    }
    const policy = {threshold:config.threshold,cooldownMs:config.cooldownMs,probeTimeoutMs:config.probeTimeoutMs}
    const selection = await policyCall('select',{routeId:route.id,upstreamIds:candidates.map(o => o.id),policy})
    const ticket = await selection.json() as Ticket|null
    const origin = candidates.find(o => o.id === ticket?.upstreamId)
    if (!origin) return failure(503,'CIRCUIT_OPEN','No available origin.',id)
    const segments = route.prefix === '/' ? 0 : route.prefix.split('/').length - 1
    const remaining = path.split('/').slice(1 + segments)
    const suffix = remaining.length ? '/' + remaining.join('/') : ''
    let response: Response
    try {
      response = await forwardDemo(c.env.DEMO,request,origin.base_path,suffix,body,origin.timeout_ms)
    } catch (error) {
      if (error instanceof GatewayError && ['UPSTREAM_ERROR','UPSTREAM_TIMEOUT'].includes(error.code)) {
        await policyCall('complete',{ticket,failed:true,policy}).catch(() => {})
      }
      throw error
    }
    // A lost completion can be recovered through lease expiry. Preserve the origin's actual result.
    await policyCall('complete',{ticket,failed:response.status>=500,policy}).catch(() => {})
    const headers = filteredHeaders(response.headers)
    const cacheStatus = await remember(slot,response,headers)
    analytics.source = 'upstream'
    return clientResponse(response,headers,id,cacheStatus)
  } catch (error) {
    if (error instanceof GatewayError) return failure(error.status, error.code, error.message, id)
    return failure(503, 'CONFIG_UNAVAILABLE', 'Route configuration unavailable.', id)
  }
})

gateway.notFound(c => failure(404, 'NOT_FOUND', 'Route unavailable.', c.get('requestId')))
export default gateway
