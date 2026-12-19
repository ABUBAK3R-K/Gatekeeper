import { routeMethods } from '../../../packages/core/src/route-methods.ts'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { isConfigPath } from '../../../packages/core/src/config-path.ts'
import { defaultCacheTtlSeconds, defaultCircuit, type RoutePolicies } from '../../../packages/core/src/route-policies.ts'
import { issueKey, revokeKey, type Statement } from '../../gateway/src/keys.ts'
import { readBody, GatewayError } from '../../gateway/src/forward.ts'
import { auth, requireSession, type Env } from './auth.ts'
import { runPlayground } from './playground.ts'

const app = new Hono<Env>()
type Ctx = Context<Env>

app.use('*', async (c, next) => {
  c.header('Cache-Control','no-store')
  c.header('Referrer-Policy','no-referrer')
  c.header('X-Request-Id',crypto.randomUUID())
  await next()
})
app.onError((error,c) => {
  let status = 503
  if (error instanceof HTTPException || error instanceof GatewayError) status = error.status
  else if (error instanceof z.ZodError || error instanceof RangeError) status = 400
  else if (/route has unrevoked keys|unique constraint|project limit|route limit|key limit/i.test(error.message)) status = 409
  else if (/cache requires GET|foreign key constraint|check constraint|not null constraint failed: upstreams.approved_origin_id/i.test(error.message)) status = 400
  const codes: Record<number,string> = {400:'INVALID_INPUT',401:'UNAUTHORIZED',403:'FORBIDDEN',
    404:'NOT_FOUND',409:'CONFLICT',413:'BODY_TOO_LARGE',415:'EXPECTED_JSON',429:'PLAYGROUND_DAILY_LIMIT',502:'PROVIDER_ERROR',504:'GATEWAY_TIMEOUT'}
  const code = codes[status] ?? 'UNAVAILABLE'
  return new Response(JSON.stringify({ error: { code, requestId: c.res.headers.get('X-Request-Id') } }), {
    status, headers: { 'Content-Type':'application/json','Cache-Control':'no-store' },
  })
})
app.get('/health', c => c.json({status:'ok'}))
app.route('/auth',auth)
app.use('/api/*', requireSession)
app.get('/api/session', c => c.json({ userId: c.get('userId'), csrfToken: c.get('csrf') }))

async function body<T extends z.ZodTypeAny>(c: Ctx, schema: T): Promise<z.output<T>> {
  if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new HTTPException(415)
  const bytes = await readBody(c.req.raw)
  let value: unknown
  try { value = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) }
  catch { throw new HTTPException(400) }
  return schema.parse(value)
}

const id = z.string().min(1).max(128)
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).refine(value => value !== 'demo')
const path = z.string().refine(isConfigPath)
const upstream = z.object({ approvedOriginId:id, basePath:path, enabled:z.boolean(),
  timeoutMs:z.number().int().min(500).max(5000).optional() }).strict()
const route = z.object({ method:z.enum(routeMethods), prefix:path, enabled:z.boolean(),
  upstreamIds:z.array(id).min(1).max(3).refine(ids => new Set(ids).size === ids.length) }).strict()
const projectEdit = z.object({ slug:slug.optional(), status:z.literal('archived').optional() }).strict()
const keyInput = z.object({ routeIds:z.array(id).min(1).max(10), expiresAt:z.number().int().nullable().optional() }).strict()
const cursor = (c: Ctx) => c.req.query('after') ?? ''

app.post('/api/projects/:id/playground', async c => {
  const input = await body(c,z.object({routeId:id}).strict())
  return c.json(await runPlayground(c.env,c.req.param('id'),input.routeId,c.get('userId'),c.req.header('Authorization')))
})

function audit(c: Ctx, projectId: string, action: string, target: string) {
  // A concurrent archive or ownership change invalidates the entire write batch.
  return c.env.DB.prepare(`INSERT INTO audit_logs (id,project_id,actor_id,action,target_id,ts)
    VALUES (?,(SELECT id FROM projects WHERE id=? AND owner_id=? AND (status='active' OR ?='project.archive')),?,?,?,?)`)
    .bind(crypto.randomUUID(),projectId,c.get('userId'),action,c.get('userId'),action,target,Date.now())
}

async function ownedProject(c: Ctx, projectId: string) {
  const row = await c.env.DB.prepare('SELECT id,slug,status,created_at FROM projects WHERE id=? AND owner_id=?')
    .bind(projectId,c.get('userId')).first<{ id:string; status:string; slug:string; created_at:number }>()
  if (!row || (row.status !== 'active' && c.req.method !== 'GET')) throw new HTTPException(404)
  return row
}

async function parent(c: Ctx, table: 'routes'|'api_keys'|'upstreams', target: string) {
  const row = await c.env.DB.prepare(`SELECT t.project_id FROM ${table} t JOIN projects p ON t.project_id=p.id
    WHERE t.id=? AND p.owner_id=? AND p.status='active'`).bind(target,c.get('userId')).first<{project_id:string}>()
  if (!row) throw new HTTPException(404)
  return row.project_id
}

app.get('/api/projects', async c => c.json((await c.env.DB.prepare(
  'SELECT id,slug,status,created_at FROM projects WHERE owner_id=? AND id>? ORDER BY id LIMIT 50'
).bind(c.get('userId'),cursor(c)).all()).results))
app.post('/api/projects', async c => {
  const input = await body(c,z.object({slug}).strict())
  const projectId = crypto.randomUUID()
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO projects (id,slug,owner_id,created_at) VALUES (?,?,?,?)')
      .bind(projectId,input.slug,c.get('userId'),Date.now()), audit(c,projectId,'project.create',projectId),
  ])
  return c.json({id:projectId},201)
})
app.get('/api/projects/:id', async c => c.json(await ownedProject(c,c.req.param('id'))))
app.patch('/api/projects/:id', async c => {
  const projectId = c.req.param('id')
  await ownedProject(c,projectId)
  const input = await body(c,projectEdit)
  if (!input.slug && !input.status) throw new HTTPException(400)
  await c.env.DB.batch([c.env.DB.prepare(`UPDATE projects SET slug=coalesce(?,slug),status=coalesce(?,status)
    WHERE id=? AND owner_id=? AND status='active'`).bind(input.slug ?? null,input.status ?? null,projectId,c.get('userId')),
    audit(c,projectId,input.status ? 'project.archive' : 'project.edit',projectId)])
  return c.body(null,204)
})

app.get('/api/approved-origins', async c => c.json((await c.env.DB.prepare(
  "SELECT id,service_binding FROM approved_origins WHERE service_binding='DEMO' AND operator_enabled=1"
).all()).results))

async function saveUpstream(c: Ctx, projectId: string, target: string, create: boolean) {
  const input = await body(c,create ? upstream : upstream.partial())
  if (!Object.keys(input).length) throw new HTTPException(400)
  const db = c.env.DB
  // Re-evaluate approval inside the write. A disabled origin yields a NULL constraint violation.
  const approved = "(SELECT id FROM approved_origins WHERE id=? AND operator_enabled=1 AND service_binding='DEMO')"
  const write = create
    ? db.prepare(`INSERT INTO upstreams (approved_origin_id,base_path,enabled,timeout_ms,id,project_id)
        VALUES (${approved},?,?,coalesce(?,3000),?,?)`)
    : db.prepare(`UPDATE upstreams SET approved_origin_id=CASE WHEN ? IS NULL THEN approved_origin_id ELSE ${approved} END,
        base_path=coalesce(?,base_path),enabled=coalesce(?,enabled),timeout_ms=coalesce(?,timeout_ms) WHERE id=? AND project_id=?`)
  const params = [input.approvedOriginId ?? null,input.basePath ?? null,input.enabled === undefined ? null : Number(input.enabled),
    input.timeoutMs ?? null,target,projectId]
  if (!create) params.unshift(input.approvedOriginId ?? null)
  await db.batch([write.bind(...params),
    audit(c,projectId,create ? 'upstream.create' : 'upstream.edit',target)])
  return c.json({id:target},create ? 201 : 200)
}
app.get('/api/projects/:id/upstreams', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  return c.json((await c.env.DB.prepare('SELECT id,approved_origin_id,base_path,enabled,timeout_ms FROM upstreams WHERE project_id=? AND id>? ORDER BY id LIMIT 50')
    .bind(p.id,cursor(c)).all()).results)
})
app.post('/api/projects/:id/upstreams', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  return saveUpstream(c,p.id,crypto.randomUUID(),true)
})
app.patch('/api/upstreams/:id', async c => {
  const target = c.req.param('id')
  return saveUpstream(c,await parent(c,'upstreams',target),target,false)
})
app.delete('/api/upstreams/:id', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'upstreams',target)
  await c.env.DB.batch([c.env.DB.prepare('UPDATE upstreams SET enabled=0 WHERE project_id=? AND id=?').bind(projectId,target),
    audit(c,projectId,'upstream.archive',target)])
  return c.body(null,204)
})
app.get('/api/projects/:id/routes', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  const rows = await c.env.DB.prepare(`SELECT r.id,r.prefix,r.method,r.enabled,r.config_version,
    (SELECT json_group_array(upstream_id) FROM route_upstreams WHERE project_id=r.project_id AND route_id=r.id) AS links
    FROM routes r WHERE project_id=? ORDER BY id`).bind(p.id).all<{links:string}>()
  return c.json(rows.results.map(({links,...fields}) => ({...fields,upstreamIds:JSON.parse(links)})))
})

async function saveRoute(c: Ctx, projectId: string, target: string, create: boolean) {
  const db = c.env.DB
  const input = await body(c,create ? route : route.partial())
  if (!Object.keys(input).length) throw new HTTPException(400)
  const write = create
    ? db.prepare('INSERT INTO routes (prefix,method,enabled,project_id,id) VALUES (?,?,?,?,?)')
    : db.prepare(`UPDATE routes SET prefix=coalesce(?,prefix),method=coalesce(?,method),
        enabled=coalesce(?,enabled),config_version=config_version+1 WHERE project_id=? AND id=?`)
  const writes: Statement[] = [write.bind(input.prefix ?? null,input.method ?? null,
    input.enabled === undefined ? null : Number(input.enabled),projectId,target)]
  if (input.upstreamIds) {
    if (!create) writes.push(db.prepare('DELETE FROM route_upstreams WHERE project_id=? AND route_id=?').bind(projectId,target))
    for (const upstreamId of input.upstreamIds) writes.push(db.prepare(
      'INSERT INTO route_upstreams (project_id,route_id,upstream_id) VALUES (?,?,?)').bind(projectId,target,upstreamId))
  }
  await db.batch([...writes,audit(c,projectId,create ? 'route.create' : 'route.edit',target)])
  return c.json({id:target},create ? 201 : 200)
}
app.post('/api/projects/:id/routes', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  return saveRoute(c,p.id,crypto.randomUUID(),true)
})
app.patch('/api/routes/:id', async c => {
  const target = c.req.param('id')
  return saveRoute(c,await parent(c,'routes',target),target,false)
})
app.delete('/api/routes/:id', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'routes',target)
  await c.env.DB.batch([c.env.DB.prepare('UPDATE routes SET enabled=0,config_version=config_version+1 WHERE project_id=? AND id=?')
    .bind(projectId,target),audit(c,projectId,'route.archive',target)])
  return c.body(null,204)
})
app.get('/api/projects/:id/keys', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  const rows = await c.env.DB.prepare(`SELECT k.id,k.prefix,k.created_at,k.expires_at,k.revoked_at,
    (SELECT json_group_array(s.route_id) FROM api_key_routes s WHERE s.project_id=k.project_id AND s.key_id=k.id) AS scopes
    FROM api_keys k WHERE k.project_id=? AND k.id>? ORDER BY k.id LIMIT 50`)
    .bind(p.id,cursor(c)).all<{scopes:string}>()
  return c.json(rows.results.map(({scopes,...metadata}) => ({...metadata,routeIds:JSON.parse(scopes)})))
})
app.post('/api/projects/:id/keys', async c => {
  const p = await ownedProject(c,c.req.param('id'))
  const input = await body(c,keyInput)
  return c.json(await issueKey(c.env.DB,p.id,input.routeIds,input.expiresAt ?? null,
    keyId => audit(c,p.id,'key.issue',keyId)),201)
})
app.delete('/api/keys/:id', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'api_keys',target)
  await revokeKey(c.env.DB,projectId,target,audit(c,projectId,'key.revoke',target))
  return c.body(null,204)
})

app.get('/api/routes/:id/policies', async c => {
  const row = await c.env.DB.prepare(`SELECT r.config_version, l.capacity, l.refill_units, l.daily_quota,
    k.enabled, k.public_contract, k.ttl_s, b.threshold, b.cooldown_ms, b.probe_timeout_ms
    FROM routes r JOIN projects p ON p.id=r.project_id
    LEFT JOIN rate_policies l ON l.route_id=r.id AND l.project_id=p.id
    LEFT JOIN cache_policies k ON k.route_id=r.id AND k.project_id=p.id
    LEFT JOIN circuit_policies b ON b.route_id=r.id AND b.project_id=p.id
    WHERE r.id=? AND p.owner_id=?`).bind(c.req.param('id'),c.get('userId')).first<{
      config_version:number; capacity:number|null; refill_units:number|null; daily_quota:number|null;
      enabled:number|null; public_contract:number|null; ttl_s:number|null;
      threshold:number|null; cooldown_ms:number|null; probe_timeout_ms:number|null
    }>()
  if (!row) throw new HTTPException(404)
  return c.json({
    configVersion:row.config_version,
    rate:row.capacity === null ? null : {capacity:row.capacity,refillMilliTokensPerSecond:row.refill_units!,dailyQuota:row.daily_quota},
    cache:{enabled:!!row.enabled,publicContract:!!row.public_contract,ttlSeconds:row.ttl_s ?? defaultCacheTtlSeconds},
    circuit:{threshold:row.threshold ?? defaultCircuit.threshold,cooldownMs:row.cooldown_ms ?? defaultCircuit.cooldownMs,
      probeTimeoutMs:row.probe_timeout_ms ?? defaultCircuit.probeTimeoutMs},
  } satisfies RoutePolicies)
})

const bucket = z.object({
  capacity: z.number().int().min(1).max(1000),
  refillMilliTokensPerSecond: z.number().int().min(1).max(100000),
}).strict()

app.put('/api/keys/:id/rate-policy', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'api_keys',target)
  const policy = await body(c,bucket)
  const db = c.env.DB
  await db.batch([db.prepare(`UPDATE api_keys SET capacity=?,refill_units=?,policy_version=policy_version+1
    WHERE project_id=? AND id=?`).bind(policy.capacity,policy.refillMilliTokensPerSecond,projectId,target),
    audit(c,projectId,'key.rate-policy',target)])
  return c.body(null,204)
})

app.put('/api/routes/:id/rate-policy', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'routes',target)
  const policy = await body(c,bucket.extend({dailyQuota:z.number().int().min(1).max(100000).nullable()}))
  const db = c.env.DB
  await db.batch([db.prepare(`INSERT INTO rate_policies (project_id,route_id,capacity,refill_units,daily_quota)
    VALUES (?,?,?,?,?) ON CONFLICT(route_id) DO UPDATE SET capacity=excluded.capacity,
    refill_units=excluded.refill_units,daily_quota=excluded.daily_quota,version=version+1`)
    .bind(projectId,target,policy.capacity,policy.refillMilliTokensPerSecond,policy.dailyQuota),
    db.prepare('UPDATE routes SET config_version=config_version+1 WHERE project_id=? AND id=?').bind(projectId,target),
    audit(c,projectId,'route.rate-policy',target)])
  return c.body(null,204)
})

app.put('/api/routes/:id/cache-policy', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'routes',target)
  const input = await body(c,z.object({
    enabled:z.boolean(), publicContract:z.boolean(), ttlSeconds:z.number().int().min(1).max(300).default(defaultCacheTtlSeconds),
  }).strict().refine(p => !p.enabled || p.publicContract))
  const db = c.env.DB
  await db.batch([db.prepare(`INSERT INTO cache_policies (route_id,project_id,enabled,public_contract,ttl_s)
    VALUES (?,?,?,?,?) ON CONFLICT(route_id) DO UPDATE SET enabled=excluded.enabled,
    public_contract=excluded.public_contract,ttl_s=excluded.ttl_s`)
    .bind(target,projectId,Number(input.enabled),Number(input.publicContract),input.ttlSeconds),
    db.prepare('UPDATE routes SET config_version=config_version+1 WHERE project_id=? AND id=?').bind(projectId,target),
    audit(c,projectId,'route.cache-policy',target)])
  return c.body(null,204)
})

app.post('/api/routes/:id/invalidate-cache', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'routes',target)
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE routes SET config_version=config_version+1 WHERE project_id=? AND id=?').bind(projectId,target),
    audit(c,projectId,'route.invalidate-cache',target),
  ])
  return c.body(null,204)
})

app.put('/api/routes/:id/circuit-policy', async c => {
  const target = c.req.param('id')
  const projectId = await parent(c,'routes',target)
  const input = await body(c,z.object({
    threshold:z.number().int().min(1).max(20), cooldownMs:z.number().int().min(1000).max(300000),
    probeTimeoutMs:z.number().int().min(500).max(30000),
  }).strict())
  const db = c.env.DB
  await db.batch([db.prepare(`INSERT INTO circuit_policies (route_id,project_id,threshold,cooldown_ms,probe_timeout_ms)
    VALUES (?,?,?,?,?) ON CONFLICT(route_id) DO UPDATE SET threshold=excluded.threshold,
    cooldown_ms=excluded.cooldown_ms,probe_timeout_ms=excluded.probe_timeout_ms`)
    .bind(target,projectId,input.threshold,input.cooldownMs,input.probeTimeoutMs),
    db.prepare('UPDATE routes SET config_version=config_version+1 WHERE project_id=? AND id=?').bind(projectId,target),
    audit(c,projectId,'route.circuit-policy',target)])
  return c.body(null,204)
})

app.get('/api/projects/:id/metrics',async c => {
  const project=await ownedProject(c,c.req.param('id'))
  const hours=z.coerce.number().int().min(1).max(168).parse(c.req.query('hours') ?? 24)
  const currentHour=Math.floor(Date.now()/3600000)*3600000
  const from=currentHour-(hours-1)*3600000
  const rows=await c.env.DB.prepare(`SELECT hour,sampling_class,sum(count) AS sample_count,
    sum(error_count) AS error_count,sum(sum_ms) AS total_duration_ms,sum(cache_hits) AS cache_hits,
    sum(limited_count) AS limited_count FROM hourly_metrics WHERE project_id=? AND hour BETWEEN ? AND ?
    GROUP BY hour,sampling_class ORDER BY hour,sampling_class`).bind(project.id,from,currentHour).all()
  return c.json({coverage:'sampled',successSampleRate:0.1,errorsBudgetLimited:true,fromMs:from,
    granularity:'hour',rows:rows.results})
})

app.get('/api/projects/:id/logs',async c => {
  const project=await ownedProject(c,c.req.param('id'))
  const limit=z.coerce.number().int().min(1).max(50).parse(c.req.query('limit') ?? 25)
  const after=c.req.query('after')
  const cursor=after === undefined ? null : /^(\d{1,15})\.([0-9a-f-]{36})$/.exec(after)
  if (after !== undefined && !cursor) throw new HTTPException(400)
  const oldest=Date.now()-7*86400000
  const upper=cursor ? Number(cursor[1]) : Date.now()+60001
  const rows=await c.env.DB.prepare(`SELECT event_id,route_id,ts,trace_id,method,status,duration_ms,cache_state,
    source,sample_rate FROM request_events WHERE project_id=? AND ts>? AND (ts,event_id)<(?,?)
    ORDER BY ts DESC,event_id DESC LIMIT ?`).bind(project.id,oldest,upper,cursor?.[2] ?? '',limit+1)
    .all<{event_id:string;ts:number}>()
  const page=rows.results.slice(0,limit)
  const last=page.at(-1)
  const nextCursor=rows.results.length>limit && last ? last.ts+'.'+last.event_id : null
  return c.json({coverage:'sampled',rows:page,nextCursor})
})

export default app
