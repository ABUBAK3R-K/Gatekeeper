import { Hono } from 'hono'

export interface Bindings {
  DB: {
    prepare(sql: string): {
      bind(...values: string[]): {
        first(): Promise<{ binding: string } | null>
      }
    }
  }
  DEMO: { fetch(request: Request): Promise<Response> }
}

const gateway = new Hono<{ Bindings: Bindings; Variables: { requestId: string } }>()
gateway.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID())
  c.header('X-Request-Id', c.get('requestId'))
  c.header('Cache-Control', 'no-store')
  await next()
})

function failure(status: number, code: string, message: string, requestId: string) {
  return Response.json({ error: { code, message, requestId } }, {
    status, headers: { 'X-Request-Id': requestId, 'Cache-Control': 'no-store' },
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
    ).bind('demo', 'GET', '/products').first()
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

gateway.notFound(c => failure(404, 'NOT_FOUND', 'Route unavailable.', c.get('requestId')))
export default gateway
