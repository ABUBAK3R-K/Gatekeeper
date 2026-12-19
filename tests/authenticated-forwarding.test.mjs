import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import gateway from '../apps/gateway/src/index.ts'
import origin from '../examples/demo-upstream/src/index.ts'
import { issueKey, revokeKey } from '../apps/gateway/src/keys.ts'
import { testNamespace } from './policy-storage.mjs'
import { decodeEnvelope } from '../packages/telemetry/src/envelope.ts'
import analyticsConsumer from '../apps/analytics-consumer/src/index.ts'

let sql, db, env, calls, key

beforeEach(async () => {
  sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys = ON')
  for (const file of ['0001_demo_routes.sql', '0002_project_routing.sql', '0003_scoped_keys.sql','0004_management.sql','0005_rate_policies.sql','0006_cache_circuit.sql','0007_upstream_timeout.sql','0008_request_analytics.sql','0009_key_issue_time.sql','0010_playground_budget.sql','0011_route_permissions.sql']) {
    sql.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  }
  sql.exec(`
    INSERT INTO users VALUES ('owner','1','Owner',0);
    INSERT INTO projects VALUES ('a','shop','owner','active',0), ('b','books','owner','active',0);
    INSERT INTO approved_origins (id,service_binding,operator_enabled) VALUES ('demo','DEMO',1);
    INSERT INTO upstreams (id,project_id,approved_origin_id,base_path,enabled) VALUES
      ('origin','a','demo','/products',1), ('other','b','demo','/products',1);
    INSERT INTO routes (id,project_id,prefix,method,enabled) VALUES
      ('read','a','/items','GET',1), ('write','a','/items','POST',1), ('books','b','/items','GET',1);
    INSERT INTO route_upstreams (project_id,route_id,upstream_id) VALUES
      ('a','read','origin'), ('a','write','origin'), ('b','books','other');
  `)
  db = {
    prepare: query => ({ bind: (...args) => ({
      first: async () => sql.prepare(query).get(...args),
      all: async () => ({ results: sql.prepare(query).all(...args) }),
      run: () => sql.prepare(query).run(...args),
    }) }),
    batch: async statements => {
      sql.exec('BEGIN')
      try {
        for (const statement of statements) statement.run()
        sql.exec('COMMIT')
      } catch (error) { sql.exec('ROLLBACK'); throw error }
    },
  }
  calls = []
  env = { DB: db, POLICY_STATE:testNamespace(), DEMO: { fetch: async req => {
    calls.push(req.clone())
    return origin.fetch(req)
  } } }
  key = await issueKey(db, 'a', ['read','write'])
})
afterEach(() => { vi.unstubAllGlobals(); sql.close(); env.POLICY_STATE.close() })

test('recording is sampled, background-only, redacted and isolated from queue failure',async()=>{
  const pending=[]
  const ctx={waitUntil:task=>pending.push(task)}
  const blocked=Promise.withResolvers()
  const send=vi.fn(()=>blocked.promise)
  env.ANALYTICS_QUEUE={send}
  const headers={authorization:'Bearer '+key.secret,cookie:'private-cookie', 'x-project-id':'forged'}
  const url='https://gateway.example/g/shop/items?password=private-query'
  const random=vi.spyOn(Math,'random').mockReturnValue(0)
  try {
    const response=await gateway.request(url,{headers},env,ctx)
    expect(response.status).toBe(200)
    expect(pending).toHaveLength(1)
    blocked.reject(Error('queue offline'))
    await Promise.all(pending)
    const text=send.mock.calls[0][0]
    const [event]=decodeEnvelope(text,Date.now()).events
    expect(event.id).toBe(response.headers.get('x-request-id'))
    expect(event.attributes).toMatchObject({project_id:'a',route_id:'read',sample_rate:0.1,source:'upstream'})
    for(const secret of [key.secret,'private-cookie','private-query','forged']) expect(text).not.toContain(secret)
    random.mockReturnValue(0.9)
    expect((await gateway.request(url,{headers},env,ctx)).status).toBe(200)
    await Promise.all(pending)
    expect(send).toHaveBeenCalledTimes(1)
    await gateway.request(url,{},env,ctx)
    expect(send).toHaveBeenCalledTimes(1)
    env.DEMO.fetch=async()=>new Response(null,{status:500})
    expect((await gateway.request(url,{headers},env,ctx)).status).toBe(500)
    await Promise.all(pending)
    expect(JSON.parse(send.mock.calls[1][0]).events[0].attributes.sample_rate).toBe(1)
  } finally {random.mockRestore()}
})

function call(path = '/g/shop/items', init = {}, secret = key.secret) {
  const headers = new Headers(init.headers)
  if (secret) headers.set('authorization', 'Bearer ' + secret)
  return gateway.request('https://gateway.example' + path, { ...init, headers }, env)
}

test('issuance stores a hash and commits key and scopes together', async () => {
  const row = sql.prepare('SELECT * FROM api_keys').get()
  expect(row.prefix).toBe(key.prefix)
  expect(row.secret_hash).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(row)).not.toContain(key.secret)
  await expect(issueKey(db, 'a', ['read','books'])).rejects.toThrow(/FOREIGN KEY/)
  expect(sql.prepare('SELECT count(*) AS n FROM api_keys').get().n).toBe(1)
})

test('one gateway response delivered twice yields one stored event and one hourly error',async()=>{
  const tasks=[]
  const deliveries=[]
  env.ANALYTICS_QUEUE={send:async text=>{deliveries.push(text)}}
  env.DEMO.fetch=async()=>new Response('upstream error',{status:503})
  const res=await gateway.request('https://gateway.example/g/shop/items',{
    headers:{authorization:'Bearer '+key.secret},
  },env,{waitUntil:task=>tasks.push(task)})
  await Promise.all(tasks)
  expect(deliveries).toHaveLength(1)
  const ack=vi.fn(),retry=vi.fn()
  const batch={messages:[{body:deliveries[0],ack,retry}]}
  await analyticsConsumer.queue(batch,{DB:db})
  await analyticsConsumer.queue(batch,{DB:db})
  expect(ack).toHaveBeenCalledTimes(2)
  expect(retry).not.toHaveBeenCalled()
  expect(sql.prepare('SELECT event_id,project_id,route_id,status,source FROM request_events').all()).toMatchObject([{
    event_id:res.headers.get('x-request-id'),project_id:'a',route_id:'read',status:503,source:'upstream',
  }])
  expect(sql.prepare('SELECT count,error_count FROM hourly_metrics').all()).toMatchObject([{count:1,error_count:1}])
})

test('200 concurrent authenticated requests admit 100, reject 100, and call the origin 100 times', async () => {
  sql.prepare('UPDATE api_keys SET capacity=100,refill_units=0 WHERE id=?').run(key.id)
  const responses = await Promise.all(Array.from({length:200}, () => call()))
  expect(responses.filter(r => r.status === 200)).toHaveLength(100)
  const rejected = responses.filter(r => r.status === 429)
  expect(rejected).toHaveLength(100)
  expect(rejected.every(r => Number(r.headers.get('retry-after')) > 0)).toBe(true)
  expect(calls).toHaveLength(100)
}, 30000)

test('single project route quota is shared across keys; unavailable coordinator fails closed', async () => {
  sql.exec("INSERT INTO rate_policies VALUES ('read','a',5,1000,1,1)")
  const secondKey = await issueKey(db,'a',['read'])
  expect((await call()).status).toBe(200)
  expect((await call(undefined,{},secondKey.secret)).status).toBe(429)
  env.POLICY_STATE.get = () => { throw Error('unavailable') }
  expect((await call()).status).toBe(503)
  expect(calls).toHaveLength(1)
})

test('GET uses the real bound handler and preserves query order and safe headers', async () => {
  const res = await call('/g/shop/%69tems?x=2&x=1&q=%2F', { headers: {
    cookie: 'session=test', connection: 'x-remove', 'x-remove': 'ignored', 'x-forwarded-host': 'spoof',
    'accept-language': 'en', 'x-api-key': 'test',
  } })
  expect(res.status).toBe(200)
  expect((await res.json()).fixture).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('https://demo.internal/products?x=2&x=1&q=%2F')
  expect(calls[0].redirect).toBe('manual')
  expect(calls[0].headers.get('accept-language')).toBe('en')
  for (const header of ['authorization','cookie','connection','x-remove','x-forwarded-host','x-api-key']) {
    expect(calls[0].headers.has(header)).toBe(false)
  }
})

test('POST forwards exactly 64 KiB once and preserves the bytes', async () => {
  const body = new Uint8Array(65536).fill(193)
  const res = await call(undefined, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } })
  expect(res.status).toBe(200)
  expect((await res.json()).accepted).toBe(true)
  expect(calls).toHaveLength(1)
  expect(new Uint8Array(await calls[0].arrayBuffer())).toEqual(body)
  expect(calls[0].headers.get('content-type')).toBe('application/octet-stream')
})

test('missing, forged, cross-project, wrong-route and expired keys produce zero calls', async () => {
  expect((await call(undefined, {}, null)).status).toBe(401)
  const forged = key.secret.slice(0,-1) + (key.secret.endsWith('0') ? '1' : '0')
  expect((await call(undefined, {}, forged)).status).toBe(401)
  expect((await call('/g/books/items')).status).toBe(401)
  const readOnly = await issueKey(db, 'a', ['read'])
  expect((await call(undefined, { method: 'POST' }, readOnly.secret)).status).toBe(403)
  sql.prepare('UPDATE api_keys SET expires_at=0 WHERE id=?').run(key.id)
  expect((await call()).status).toBe(401)
  expect(calls).toHaveLength(0)
})

test('revocation checks project ownership and takes effect on the next request', async () => {
  await revokeKey(db, 'b', key.id)
  expect((await call()).status).toBe(200)
  await revokeKey(db, 'a', key.id)
  expect((await call()).status).toBe(401)
  expect(calls).toHaveLength(1)
})

test('oversize bodies, invalid paths and disabled approvals never reach the origin', async () => {
  for (const headers of [{}, { 'content-length': '1' }, { 'content-length': '65537' }]) {
    expect((await call(undefined, { method: 'POST', body: new Uint8Array(65537), headers })).status).toBe(413)
  }
  expect((await call('/g/shop/items/a%2Fb')).status).toBe(400)
  sql.exec('UPDATE approved_origins SET operator_enabled=0')
  expect((await call()).status).toBe(503)
  expect(calls).toHaveLength(0)
})

test('redirects are rejected and upstream failure never retries a POST', async () => {
  env.DEMO.fetch = async req => { calls.push(req); return Response.redirect('https://unused.example') }
  const redirect = await call(undefined, { method: 'POST' })
  expect(redirect.status).toBe(502)
  expect(redirect.headers.has('location')).toBe(false)
  expect(calls).toHaveLength(1)
  env.DEMO.fetch = async req => { calls.push(req); throw Error('private information') }
  expect((await call(undefined, { method: 'POST' })).status).toBe(502)
  expect(calls).toHaveLength(2)
})

test('key store failure returns 503 without calling the service', async () => {
  sql.exec('DROP TABLE api_key_routes')
  const res = await call()
  expect(res.status).toBe(503)
  expect((await res.json()).error.code).toBe('CONFIG_UNAVAILABLE')
  expect(calls).toHaveLength(0)
})

test('origin deadline returns 504 after a single attempt', async () => {
  sql.exec("UPDATE upstreams SET timeout_ms=500 WHERE id='origin'")
  env.DEMO.fetch = req => {
    calls.push(req)
    return new Promise(() => {}) // An unresponsive service can ignore cancellation.
  }
  const res = await call()
  expect(res.status).toBe(504)
  expect(calls[0].signal.aborted).toBe(true)
  expect(calls).toHaveLength(1)
}, 8000)

test('raw suffix and safe upstream status, headers and body survive forwarding', async () => {
  env.DEMO.fetch = async req => {
    calls.push(req)
    return new Response('absent', { status: 404, headers: {
      connection: 'x-hidden', 'x-hidden': 'private', 'set-cookie': 'sid=test', etag: '"v1"',
    } })
  }
  const res = await call('/g/shop/items/a%20b/')
  expect(calls[0].url).toBe('https://demo.internal/products/a%20b/')
  expect(res.status).toBe(404)
  expect(await res.text()).toBe('absent')
  expect(res.headers.get('etag')).toBe('"v1"')
  expect(res.headers.has('set-cookie')).toBe(false)
  expect(res.headers.has('x-hidden')).toBe(false)
})

test('public GET cache respects rate admission, credentials, destination approval and policy version', async () => {
  const entries = new Map()
  vi.stubGlobal('caches',{default:{
    match: async k => entries.get(k.url)?.clone(),
    put: async (k,r) => entries.set(k.url,r),
  }})
  sql.exec("INSERT INTO cache_policies VALUES ('read','a',1,1,30)")
  const first = await call()
  expect(first.headers.get('x-gatekeeper-cache')).toBe('MISS')
  const hit = await call()
  expect(hit.headers.get('x-gatekeeper-cache')).toBe('HIT')
  expect(hit.headers.get('x-request-id')).not.toBe(first.headers.get('x-request-id'))
  expect(hit.headers.get('cache-control')).toBe('no-store')
  expect(await hit.json()).toEqual(await first.json())
  expect(calls).toHaveLength(1)
  expect((await call(undefined,{},null)).status).toBe(401)
  expect((await call(undefined,{headers:{cookie:'private=yes'}})).headers.get('x-gatekeeper-cache')).toBe('BYPASS')
  expect(calls).toHaveLength(2)
  sql.exec("UPDATE routes SET config_version=config_version+1 WHERE id='read'")
  expect((await call()).headers.get('x-gatekeeper-cache')).toBe('MISS')
  expect(calls).toHaveLength(3)
  sql.exec("INSERT INTO rate_policies VALUES ('read','a',10,1000,1,1)")
  expect((await call()).headers.get('x-gatekeeper-cache')).toBe('HIT')
  expect((await call()).status).toBe(429)
  expect(calls).toHaveLength(3)
  sql.exec('DELETE FROM rate_policies; UPDATE approved_origins SET operator_enabled=0')
  expect((await call()).status).toBe(503)
  await revokeKey(db,'a',key.id)
  expect((await call()).status).toBe(401)
})

test('three origin failures open the circuit and another route keeps serving', async () => {
  sql.exec("INSERT INTO upstreams (id,project_id,approved_origin_id,base_path,enabled) VALUES ('healthy','a','demo','/products',1)")
  sql.exec("UPDATE route_upstreams SET upstream_id='healthy' WHERE route_id='write'")
  env.DEMO.fetch = async req => { calls.push(req); return new Response('fixture',{status:req.method === 'GET' ? 500 : 200}) }
  for (let i=0;i<3;i++) expect((await call()).status).toBe(500)
  expect((await call()).status).toBe(503)
  expect(calls).toHaveLength(3)
  expect((await call(undefined,{method:'POST'})).status).toBe(200)
  expect(calls).toHaveLength(4)
})

test('only one real gateway request reaches the recovering origin after cooldown', async () => {
  const time = vi.spyOn(Date,'now')
  const start = Date.now()
  let release
  const probeStarted = Promise.withResolvers()
  try {
    time.mockReturnValue(start)
    env.DEMO.fetch = async req => {calls.push(req); return new Response(null,{status:503})}
    for (let i=0;i<3;i++) expect((await call()).status).toBe(503)
    expect(calls).toHaveLength(3)
    time.mockReturnValue(start+30000)
    env.DEMO.fetch = req => {
      calls.push(req)
      return new Promise(resolve => {release = resolve; probeStarted.resolve()})
    }
    const recovery = call()
    await probeStarted.promise
    const competing = await Promise.all([call(),call(),call()])
    expect(competing.every(r => r.status === 503)).toBe(true)
    expect(calls).toHaveLength(4)
    release(new Response('healthy'))
    expect((await recovery).status).toBe(200)
    env.DEMO.fetch = async req => {calls.push(req); return new Response('normal')}
    expect((await call()).status).toBe(200)
    expect(calls).toHaveLength(5)
  } finally {time.mockRestore()}
})
