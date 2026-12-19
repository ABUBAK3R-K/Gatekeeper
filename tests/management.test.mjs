import { decodeEnvelope } from '../packages/telemetry/src/envelope.ts'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import management from '../apps/management-api/src/index.ts'
import { mutate, request as consoleRequest } from '../apps/dashboard/src/api.ts'
import { registerRoute } from '../apps/dashboard/src/create-route.tsx'
import { registerUpstream } from '../apps/dashboard/src/upstreams.tsx'
import { issueScopedKey } from '../apps/dashboard/src/issue-key.tsx'
import { revokeScopedKey } from '../apps/dashboard/src/keys.tsx'
import { saveRoutePolicy } from '../apps/dashboard/src/policy-form.tsx'
import { sendDemoRequest } from '../apps/dashboard/src/playground.tsx'
import { sampleTotals } from '../apps/dashboard/src/analytics.tsx'
import gateway from '../apps/gateway/src/index.ts'
import demo from '../examples/demo-upstream/src/index.ts'
import { testNamespace } from './policy-storage.mjs'

const origin = 'https://admin.example'
let sql, env, githubId, github, exchange
const read = name => readFileSync(new URL('../' + name,import.meta.url),'utf8')
beforeEach(() => {
  sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  for (const name of ['0001_demo_routes','0002_project_routing','0003_scoped_keys','0004_management','0005_rate_policies','0006_cache_circuit','0007_upstream_timeout','0008_request_analytics','0009_key_issue_time','0010_playground_budget','0011_route_permissions']) {
    sql.exec(read('migrations/' + name + '.sql'))
  }
  sql.exec(read('seeds/approved-demo.sql'))
  function statement(query,args = []) {
    return {
      bind: (...values) => statement(query,values),
      first: () => sql.prepare(query).get(...args),
      all: () => ({results:sql.prepare(query).all(...args)}),
      run: () => sql.prepare(query).run(...args),
    }
  }
  env = { POLICY_STATE:testNamespace(), MANAGEMENT_ORIGIN:origin, GITHUB_CLIENT_ID:'test-client', GITHUB_CLIENT_SECRET:'test-secret',
    ALLOWED_GITHUB_IDS:'11,22', DB:{prepare:statement, batch: async statements => {
      sql.exec('BEGIN')
      try {
        const results = statements.map(s => s.run())
        sql.exec('COMMIT')
        return results
      } catch (error) { sql.exec('ROLLBACK'); throw error }
    } } }
  githubId = 11
  github = vi.fn(async (url,init) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      exchange = init.body
      return Response.json({access_token:'provider-test-token'})
    }
    if (url === 'https://api.github.com/user') return Response.json({id:githubId,login:'owner-' + githubId})
    throw Error('Unexpected outbound request')
  })
  vi.stubGlobal('fetch',github)
})
afterEach(() => { vi.unstubAllGlobals(); sql.close(); env.POLICY_STATE.close() })

function request(path, method = 'GET', auth = {}, data, extra = {}) {
  return management.request(origin + path, {
    method, headers:{
      ...(auth.cookie && {Cookie:auth.cookie}),
      ...(method !== 'GET' && {Origin:origin,'X-CSRF-Token':auth.csrf ?? '', 'Content-Type':'application/json'}),
      ...extra,
    }, ...(data !== undefined && {body:JSON.stringify(data)}),
  },env)
}
function cookieFrom(response,name) {
  return response.headers.getSetCookie().find(line => line.startsWith(name + '='))?.split(';')[0]
}
async function start() {
  const res = await request('/auth/github')
  const url = new URL(res.headers.get('location'))
  return {url,cookie:cookieFrom(res,'__Host-gk_login')}
}
async function login(id) {
  githubId = id
  const {url,cookie} = await start()
  const response = await request('/auth/callback?code=sample&state=' + url.searchParams.get('state'),'GET',{cookie})
  expect(response.status).toBe(302)
  expect(response.headers.get('Location')).toBe('/app')
  const sessionCookie = cookieFrom(response,'__Host-gk_session')
  const attributes = response.headers.getSetCookie().find(value => value.startsWith('__Host-gk_session='))
  for (const flag of ['HttpOnly','Secure','Path=/','SameSite=Lax']) expect(attributes).toContain(flag)
  const session = await (await request('/api/session','GET',{cookie:sessionCookie})).json()
  return {cookie:sessionCookie,csrf:session.csrfToken}
}
async function create(auth,path,input) {
  const res = await request(path,'POST',auth,input)
  expect(res.status).toBe(201)
  return res.json()
}
async function setupProject(owner) {
  const project = await create(owner,'/api/projects',{slug:'shop'})
  const prefix = '/api/projects/' + project.id
  const upstream = await create(owner,prefix + '/upstreams',{approvedOriginId:'bound-demo',basePath:'/products',enabled:true})
  const route = await create(owner,prefix + '/routes',{method:'GET',prefix:'/items',enabled:true,upstreamIds:[upstream.id]})
  const key = await create(owner,prefix + '/keys',{routeIds:[route.id]})
  return {project,prefix,upstream,route,key}
}

test('OAuth binds state to the initiating browser, uses S256 and restricts numeric GitHub identity', async () => {
  const {url,cookie} = await start()
  expect(url.origin).toBe('https://github.com')
  expect(url.searchParams.get('redirect_uri')).toBe(origin + '/auth/callback')
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  const callback = '/auth/callback?code=x&state='
  expect((await request(callback + 'wrong','GET',{cookie})).status).toBe(401)
  expect((await request(callback + url.searchParams.get('state'))).status).toBe(401)
  expect(github).not.toHaveBeenCalled()
  githubId = 99
  expect((await request(callback + url.searchParams.get('state'),'GET',{cookie})).status).toBe(403)
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(exchange.get('code_verifier')))
  expect(Buffer.from(hash).toString('base64url')).toBe(url.searchParams.get('code_challenge'))
  expect(sql.prepare('SELECT count(*) n FROM sessions').get().n).toBe(0)
})

test('session expires, logout invalidates it, and mutations require origin and CSRF token', async () => {
  expect((await request('/api/projects')).status).toBe(401)
  const owner = await login(11)
  expect((await request('/api/projects','POST',owner,{slug:'shop'},{Origin:'https://other.example'})).status).toBe(403)
  expect((await request('/api/projects','POST',{cookie:owner.cookie},{slug:'shop'})).status).toBe(403)
  expect((await request('/auth/logout','POST',owner)).status).toBe(204)
  expect((await request('/api/session','GET',owner)).status).toBe(401)
  const second = await login(11)
  env.ALLOWED_GITHUB_IDS = '22'
  expect((await request('/api/session','GET',second)).status).toBe(401)
  env.ALLOWED_GITHUB_IDS = '11,22'
  sql.exec('UPDATE sessions SET expires_at=0')
  expect((await request('/api/session','GET',second)).status).toBe(401)
})

test('unrelated owner cannot enumerate, read or mutate project resources by ID', async () => {
  const owner = await login(11)
  const other = await login(22)
  const {prefix,route,upstream,key} = await setupProject(owner)
  expect(await (await request('/api/projects','GET',other)).json()).toEqual([])
  for (const [path,method] of [[prefix,'GET'],[prefix,'PATCH'],[prefix+'/routes','GET'],
    [prefix+'/upstreams','POST'],[prefix+'/keys','POST'],['/api/routes/'+route.id,'PATCH'],
    ['/api/upstreams/'+upstream.id,'DELETE'],['/api/keys/'+key.id,'DELETE']]) {
    expect((await request(path,method,other)).status).toBe(404)
  }
  expect(sql.prepare('SELECT count(*) n FROM audit_logs').get().n).toBe(4)
})

test('management changes drive the real gateway and the key is revealed once', async () => {
  const owner = await login(11)
  const {prefix,route,key,upstream} = await setupProject(owner)
  const forward = () => gateway.request('https://gateway.example/g/shop/items', {
    headers:{authorization:'Bearer '+key.secret},
  },{ DB:env.DB, POLICY_STATE:env.POLICY_STATE, DEMO:{fetch:req => demo.fetch(req)} })
  expect((await forward()).status).toBe(200)
  const list = await (await request(prefix+'/keys','GET',owner)).json()
  expect(list[0].prefix).toBe(key.prefix)
  expect(list[0].routeIds).toEqual([route.id])
  expect(list[0]).not.toHaveProperty('secret_hash')
  expect(JSON.stringify(list)).not.toContain(key.secret)
  expect((await request(prefix+'/routes','POST',owner,{
    method:'GET',prefix:'/items',enabled:true,upstreamIds:[upstream.id],
  })).status).toBe(409)
  expect((await request('/api/routes/'+route.id,'PATCH',owner,{upstreamIds:['missing']})).status).toBe(400)
  expect((await forward()).status).toBe(200)
  expect((await request('/api/routes/'+route.id,'PATCH',owner,{enabled:false})).status).toBe(200)
  expect((await forward()).status).toBe(404)
  expect((await request('/api/routes/'+route.id,'PATCH',owner,{enabled:true})).status).toBe(200)
  expect((await request('/api/keys/'+key.id,'DELETE',owner)).status).toBe(204)
  expect((await forward()).status).toBe(401)
  expect((await request(prefix,'PATCH',owner,{status:'archived'})).status).toBe(204)
  expect((await request(prefix+'/keys','POST',owner,{routeIds:[route.id]})).status).toBe(404)
  expect(JSON.stringify(sql.prepare('SELECT * FROM audit_logs').all())).not.toContain(key.secret)
})

function connectConsole(owner) {
  vi.stubGlobal('fetch',(path,options) => {
    expect(options.credentials).toBe('same-origin')
    const headers = new Headers(options.headers)
    headers.set('Origin',origin)
    headers.set('Cookie',owner.cookie)
    return management.request(origin + path,{...options,headers},env)
  })
}

test('playground sends scoped fixture calls through real gateway authentication, caching and admission', async () => {
  const owner = await login(11)
  const {project,route,key,upstream,prefix} = await setupProject(owner)
  const post = await create(owner,prefix+'/routes',{method:'POST',prefix:'/items',enabled:true,upstreamIds:[upstream.id]})
  const postKey = await create(owner,prefix+'/keys',{routeIds:[post.id]})
  const entries = new Map()
  vi.stubGlobal('caches',{default:{match:async r => entries.get(r.url)?.clone(),put:async (r,v) => entries.set(r.url,v)}})
  const upstreamCalls = []
  env.GATEWAY = {fetch:r => {
    expect(r.headers.has('cookie')).toBe(false)
    expect(r.headers.has('x-csrf-token')).toBe(false)
    return gateway.fetch(r,{...env,DEMO:{fetch:async req => {
      expect(req.headers.has('authorization')).toBe(false)
      upstreamCalls.push(await req.clone().text())
      return demo.fetch(req)
    }}})
  }}
  connectConsole(owner)
  const run = (target,secret) => sendDemoRequest(project.id,target,secret,owner.csrf)
  expect((await run(route.id,'')).status).toBe(401)
  expect((await run(post.id,key.secret)).status).toBe(403)
  const accepted = await run(post.id,postKey.secret)
  expect(accepted).toMatchObject({method:'POST',path:'/g/shop/items',status:200,truncated:false})
  expect(JSON.parse(accepted.body)).toEqual({fixture:true,accepted:true})
  expect(upstreamCalls).toEqual(['{"fixture":true}'])
  await mutate('/api/routes/'+route.id+'/cache-policy','PUT',owner.csrf,{enabled:true,publicContract:true,ttlSeconds:30})
  expect((await run(route.id,key.secret)).headers['x-gatekeeper-cache']).toBe('MISS')
  expect((await run(route.id,key.secret)).headers['x-gatekeeper-cache']).toBe('HIT')
  await mutate('/api/routes/'+route.id+'/rate-policy','PUT',owner.csrf,{capacity:1,refillMilliTokensPerSecond:1,dailyQuota:1})
  expect((await run(route.id,key.secret)).status).toBe(200)
  const limited = await run(route.id,key.secret)
  expect(limited.status).toBe(429)
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
  expect(limited.headers['x-request-id']).toBeTruthy()
  expect(JSON.stringify(limited)).not.toContain(key.secret)
  await mutate('/api/upstreams/'+upstream.id,'PATCH',owner.csrf,{basePath:'/unavailable'})
  const failureRoute = await create(owner,prefix+'/routes',{method:'GET',prefix:'/failure',enabled:true,upstreamIds:[upstream.id]})
  const failureKey = await create(owner,prefix+'/keys',{routeIds:[failureRoute.id]})
  const failure = await run(failureRoute.id,failureKey.secret)
  expect(failure.status).toBe(503)
  expect(JSON.parse(failure.body)).toMatchObject({fixture:true,error:'Simulated upstream failure'})
})

test('playground rejects unauthorized, disabled and archived routes before spending a run', async () => {
  const owner = await login(11)
  const other = await login(22)
  const {route,prefix} = await setupProject(owner)
  const url = prefix+'/playground'
  const input = {routeId:route.id}
  env.GATEWAY = {fetch:vi.fn()}
  expect((await request(url,'POST',{},input)).status).toBe(401)
  expect((await request(url,'POST',other,input)).status).toBe(404)
  expect((await request(url,'POST',{...owner,csrf:'stale'},input)).status).toBe(403)
  expect((await request(url,'POST',owner,{...input,url:'https://example.com'})).status).toBe(400)
  const second = await create(owner,'/api/projects',{slug:'second'})
  expect((await request('/api/projects/'+second.id+'/playground','POST',owner,input)).status).toBe(404)
  await request('/api/routes/'+route.id,'PATCH',owner,{enabled:false})
  expect((await request(url,'POST',owner,input)).status).toBe(404)
  await request('/api/routes/'+route.id,'PATCH',owner,{enabled:true})
  await request(prefix,'PATCH',owner,{status:'archived'})
  expect((await request(url,'POST',owner,input)).status).toBe(404)
  expect(env.GATEWAY.fetch).not.toHaveBeenCalled()
  expect(sql.prepare('SELECT count(*) n FROM playground_usage').get().n).toBe(0)
})

test('playground reserves the final daily slot once and caps the returned body and headers', async () => {
  const owner = await login(11)
  const {project,route,prefix} = await setupProject(owner)
  const day = Math.floor(Date.now()/86400000)
  sql.prepare('INSERT INTO playground_usage VALUES (?,?,99)').run(project.id,day)
  env.GATEWAY = {fetch:vi.fn(() => new Response('A'.repeat(8193),{headers:{
    'Set-Cookie':'internal=private','X-Private':'hidden','X-Request-Id':'fixture-trace',
  }}))}
  const run = () => request(prefix+'/playground','POST',owner,{routeId:route.id})
  const responses = await Promise.all([run(),run()])
  expect(responses.map(r => r.status).sort()).toEqual([200,429])
  const result = await responses.find(r => r.status === 200).json()
  expect(result.truncated).toBe(true)
  expect(result.body).toBe('A'.repeat(8192))
  expect(result.headers['x-request-id']).toBe('fixture-trace')
  expect(result.headers).not.toHaveProperty('set-cookie')
  expect(result.headers).not.toHaveProperty('x-private')
  expect(env.GATEWAY.fetch).toHaveBeenCalledTimes(1)
  sql.prepare('UPDATE playground_usage SET utc_day=?').run(day-1)
  env.GATEWAY.fetch.mockRejectedValueOnce(new Error('fixture interruption'))
  expect((await run()).status).toBe(502)
  expect(sql.prepare('SELECT runs,utc_day FROM playground_usage').get()).toEqual({runs:1,utc_day:day})
})

test('console registers an approved upstream and creates a usable scoped gateway route', async () => {
  const owner = await login(11)
  connectConsole(owner)
  const project = await mutate('/api/projects','POST',owner.csrf,{slug:'catalog'})
  const base = '/api/projects/' + project.id
  const [origin] = await consoleRequest('/api/approved-origins')
  const upstreamForm = new FormData()
  upstreamForm.set('origin',origin.id)
  upstreamForm.set('timeout','1250')
  upstreamForm.set('basePath','/products')
  const upstream = await registerUpstream(base+'/upstreams',owner.csrf,upstreamForm)
  expect(await consoleRequest(base+'/upstreams')).toMatchObject([{id:upstream.id,base_path:'/products',timeout_ms:1250}])
  const routeForm = new FormData()
  routeForm.set('method','POST')
  routeForm.set('prefix','/items')
  routeForm.set('enabled','on')
  const route = await registerRoute(base,owner.csrf,routeForm,[upstream.id],[])
  const routes = await consoleRequest(base+'/routes')
  expect(routes).toMatchObject([{id:route.id,method:'POST',prefix:'/items',upstreamIds:[upstream.id],enabled:1}])
  await expect(registerRoute(base,owner.csrf,routeForm,[upstream.id],routes)).rejects.toThrow('already exists')
  await expect(registerRoute(base,owner.csrf,routeForm,[upstream.id],[])).rejects.toThrow('conflicts')
  const key = await mutate(base+'/keys','POST',owner.csrf,{routeIds:[route.id]})
  const res = await gateway.request('https://gateway.example/g/catalog/items',
    {method:'POST',headers:{Authorization:'Bearer '+key.secret}}, {...env,DEMO:{fetch:req => demo.fetch(req)}})
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({fixture:true,accepted:true})
  routeForm.delete('enabled')
  routeForm.set('method','GET')
  await registerRoute(base,owner.csrf,routeForm,[upstream.id],routes)
  expect(await consoleRequest(base+'/routes')).toContainEqual(expect.objectContaining({method:'GET',enabled:0}))
})

test('dashboard key scope, one-time disclosure and revocation are enforced by the gateway', async () => {
  const owner = await login(11)
  const {prefix,route,upstream} = await setupProject(owner)
  await create(owner,prefix+'/routes',{method:'POST',prefix:'/items',enabled:true,upstreamIds:[upstream.id]})
  connectConsole(owner)
  const fields = new FormData()
  fields.append('route',route.id)
  const expiry = new Date(Date.now()+86400000).toISOString()
  fields.set('expiry',expiry)
  const issued = await issueScopedKey(prefix,owner.csrf,fields)
  const keys = await consoleRequest(prefix+'/keys')
  const metadata = keys.find(row => row.id === issued.id)
  expect(metadata).toEqual({id:issued.id,prefix:issued.prefix,routeIds:[route.id],created_at:expect.any(Number),
    revoked_at:null,expires_at:Date.parse(expiry)})
  expect(JSON.stringify(keys)).not.toContain(issued.secret)
  const forward = method => gateway.request('https://gateway.example/g/shop/items',{
    method,headers:{Authorization:'Bearer '+issued.secret}
  },{...env,DEMO:{fetch:req => demo.fetch(req)}})
  expect((await forward('GET')).status).toBe(200)
  expect((await forward('POST')).status).toBe(403)
  await revokeScopedKey(issued.id,owner.csrf)
  expect((await forward('GET')).status).toBe(401)
  expect((await consoleRequest(prefix+'/keys')).find(row => row.id === issued.id).revoked_at).toEqual(expect.any(Number))
  expect(JSON.stringify(sql.prepare('SELECT * FROM audit_logs').all())).not.toContain(issued.secret)
})

test('dashboard rejects missing scope and invalid expiry before issuing a key', async () => {
  const fields = new FormData()
  await expect(issueScopedKey('/api/projects/test','csrf',fields)).rejects.toThrow('Select one')
  fields.append('route','read')
  for (const expiry of ['invalid','2000-01-01T00:00']) {
    fields.set('expiry',expiry)
    await expect(issueScopedKey('/api/projects/test','csrf',fields)).rejects.toThrow('future expiry')
  }
  expect(github).not.toHaveBeenCalled()
})

test('interrupted key issuance directs the owner to reconcile the list without replaying the write', async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
  vi.stubGlobal('fetch',fetch)
  const fields = new FormData()
  fields.append('route','read')
  await expect(issueScopedKey('/api/projects/test','csrf',fields)).rejects.toThrow('Reload the key list')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('issue time migration restores known historical timestamps and preserves unaudited keys', async () => {
  const owner = await login(11)
  const {prefix,route,key} = await setupProject(owner)
  const legacy = await create(owner,prefix+'/keys',{routeIds:[route.id]})
  sql.prepare("DELETE FROM audit_logs WHERE target_id=?").run(legacy.id)
  sql.exec('ALTER TABLE api_keys DROP COLUMN created_at')
  sql.exec(read('migrations/0009_key_issue_time.sql'))
  const issued = sql.prepare("SELECT ts FROM audit_logs WHERE action='key.issue' AND target_id=?").get(key.id)
  const rows = await (await request(prefix+'/keys','GET',owner)).json()
  expect(rows.find(row => row.id === key.id).created_at).toBe(issued.ts)
  expect(rows.find(row => row.id === legacy.id).created_at).toBeNull()
})

test('configuration forms reject invalid path and upstream count before sending a write', async () => {
  const fields = new FormData()
  for (const path of ['/../products','//example.com','/a%2fb','/products?x=1']) {
    fields.set('basePath',path)
    await expect(registerUpstream('/api/projects/test/upstreams','test',fields)).rejects.toThrow('Enter /')
  }
  fields.set('prefix','/')
  for (const ids of [[],['1','2','3','4']]) {
    await expect(registerRoute('/api/projects/test','test',fields,ids,[])).rejects.toThrow('one to three')
  }
  expect(github).not.toHaveBeenCalled()
})

test('console route action changes gateway admission after an authenticated write', async () => {
  const owner = await login(11)
  const {route,key} = await setupProject(owner)
  connectConsole(owner)
  const forward = () => gateway.request('https://gateway.example/g/shop/items',
    {headers:{Authorization:'Bearer ' + key.secret}}, {...env,DEMO:{fetch:req => demo.fetch(req)}})
  const path = '/api/routes/' + route.id
  await expect(mutate(path,'PATCH','stale',{enabled:false})).rejects.toThrow('Access denied')
  expect((await forward()).status).toBe(200)
  await mutate(path,'PATCH',owner.csrf,{enabled:false})
  expect((await forward()).status).toBe(404)
  await mutate(path,'PATCH',owner.csrf,{enabled:true})
  expect((await forward()).status).toBe(200)
})

test('overview sums observed events across sampling classes without extrapolation', () => {
  expect(sampleTotals([])).toEqual({requests:0,errors:0,hits:0,limited:0})
  expect(sampleTotals([
    {sample_count:3,error_count:0,cache_hits:2,limited_count:0},
    {sample_count:2,error_count:2,cache_hits:0,limited_count:1},
  ])).toEqual({requests:5,errors:2,hits:2,limited:1})
})

test('configuration validates inputs, enabled approved origins and the project cap', async () => {
  const owner = await login(11)
  expect((await request('/api/projects','POST',owner,{slug:'demo'})).status).toBe(400)
  const project = await create(owner,'/api/projects',{slug:'one'})
  const path = '/api/projects/'+project.id+'/upstreams'
  expect((await request(path,'POST',owner,{url:'https://example.com'})).status).toBe(400)
  sql.exec('UPDATE approved_origins SET operator_enabled=0')
  expect((await request(path,'POST',owner,{approvedOriginId:'bound-demo',basePath:'/',enabled:true})).status).toBe(400)
  await create(owner,'/api/projects',{slug:'two'})
  await create(owner,'/api/projects',{slug:'three'})
  expect((await request('/api/projects','POST',owner,{slug:'four'})).status).toBe(409)
})

test('issued key quota recovers after revocation and failed changes leave no audit entry', async () => {
  const owner = await login(11)
  const {prefix,route,key,upstream} = await setupProject(owner)
  for (let n = 0; n < 4; n++) await create(owner,prefix+'/keys',{routeIds:[route.id]})
  expect((await request(prefix+'/keys','POST',owner,{routeIds:[route.id]})).status).toBe(409)
  expect(sql.prepare("SELECT count(*) n FROM audit_logs WHERE action='key.issue'").get().n).toBe(5)
  await request('/api/keys/'+key.id,'DELETE',owner)
  await create(owner,prefix+'/keys',{routeIds:[route.id]})
  expect((await request('/api/upstreams/'+upstream.id,'PATCH',owner,{timeoutMs:499})).status).toBe(400)
  expect((await request('/api/upstreams/'+upstream.id,'PATCH',owner,{basePath:'/changed',timeoutMs:750})).status).toBe(200)
  const list = await (await request(prefix+'/upstreams','GET',owner)).json()
  expect(list[0].base_path).toBe('/changed')
  expect(list[0].timeout_ms).toBe(750)
})

test('only owners can apply bounded, versioned and audited rate policies', async () => {
  const owner = await login(11)
  const other = await login(22)
  const {route,key} = await setupProject(owner)
  const policy = {capacity:5,refillMilliTokensPerSecond:500}
  const routePath = '/api/routes/'+route.id+'/rate-policy'
  const keyPath = '/api/keys/'+key.id+'/rate-policy'
  expect((await request(keyPath,'PUT',other,policy)).status).toBe(404)
  expect((await request(routePath,'PUT',other,{...policy,dailyQuota:10})).status).toBe(404)
  expect((await request(keyPath,'PUT',owner,{...policy,refillMilliTokensPerSecond:0})).status).toBe(400)
  expect((await request(keyPath,'PUT',owner,policy)).status).toBe(204)
  for (const dailyQuota of [10,null]) expect((await request(routePath,'PUT',owner,{...policy,dailyQuota})).status).toBe(204)
  expect(sql.prepare('SELECT version,daily_quota FROM rate_policies').get()).toMatchObject({version:2,daily_quota:null})
  expect(sql.prepare('SELECT policy_version FROM api_keys').get().policy_version).toBe(2)
  expect(sql.prepare("SELECT count(*) n FROM audit_logs WHERE action LIKE '%.rate-policy'").get().n).toBe(3)
})

test('cache and breaker policies are bounded, tenant-scoped and versioned', async () => {
  const owner = await login(11)
  const other = await login(22)
  const {route} = await setupProject(owner)
  const base = '/api/routes/'+route.id
  const cache = {enabled:true,publicContract:true,ttlSeconds:30}
  const circuit = {threshold:3,cooldownMs:30000,probeTimeoutMs:5000}
  for (const [suffix,policy] of [['/cache-policy',cache],['/circuit-policy',circuit]]) {
    expect((await request(base+suffix,'PUT',other,policy)).status).toBe(404)
    expect((await request(base+suffix,'PUT',owner,policy)).status).toBe(204)
  }
  expect((await request(base+'/cache-policy','PUT',owner,{...cache,publicContract:false})).status).toBe(400)
  expect((await request(base+'/circuit-policy','PUT',owner,{...circuit,threshold:0})).status).toBe(400)
  expect(sql.prepare('SELECT config_version FROM routes').get().config_version).toBe(3)
})

test('owners can inspect default policies on archived routes while invalidation requires an active owned route', async () => {
  const owner = await login(11)
  const other = await login(22)
  const {prefix,route} = await setupProject(owner)
  const base = '/api/routes/' + route.id
  expect((await request(base+'/policies','GET',other)).status).toBe(404)
  expect((await request(base+'/invalidate-cache','POST',other)).status).toBe(404)
  expect((await request(base+'/invalidate-cache','POST',{...owner,csrf:'stale'})).status).toBe(403)
  await request(prefix,'PATCH',owner,{status:'archived'})
  expect(await (await request(base+'/policies','GET',owner)).json()).toEqual({
    configVersion:1, rate:null, cache:{enabled:false,publicContract:false,ttlSeconds:30},
    circuit:{threshold:3,cooldownMs:30000,probeTimeoutMs:5000},
  })
  expect((await request(base+'/invalidate-cache','POST',owner)).status).toBe(404)
  expect(sql.prepare("SELECT count(*) n FROM audit_logs WHERE action='route.invalidate-cache'").get().n).toBe(0)
})

test('dashboard cache configuration and invalidation change the response served by the gateway', async () => {
  const owner = await login(11)
  const {route,key} = await setupProject(owner)
  connectConsole(owner)
  const entries = new Map()
  vi.stubGlobal('caches',{default:{match:async req => entries.get(req.url)?.clone(),put:async (req,res) => entries.set(req.url,res)}})
  const origin = vi.fn(() => new Response('public fixture'))
  const call = () => gateway.request('https://gateway.example/g/shop/items',
    {headers:{Authorization:'Bearer '+key.secret}}, {...env,DEMO:{fetch:origin}})
  const fields = new FormData()
  fields.set('enabled','on')
  fields.set('ttl','17')
  await expect(saveRoutePolicy(route.id,'cache',fields,owner.csrf)).rejects.toThrow('public data')
  fields.set('public','on')
  await saveRoutePolicy(route.id,'cache',fields,owner.csrf)
  const base = '/api/routes/'+route.id
  expect((await call()).headers.get('x-gatekeeper-cache')).toBe('MISS')
  expect((await call()).headers.get('x-gatekeeper-cache')).toBe('HIT')
  await mutate(base+'/invalidate-cache','POST',owner.csrf)
  expect((await call()).headers.get('x-gatekeeper-cache')).toBe('MISS')
  expect(origin).toHaveBeenCalledTimes(2)
  expect(await consoleRequest(base+'/policies')).toMatchObject({configVersion:3,cache:{enabled:true,publicContract:true,ttlSeconds:17}})
  expect(sql.prepare("SELECT count(*) n FROM audit_logs WHERE action='route.invalidate-cache'").get().n).toBe(1)
})

test('dashboard rate and circuit settings are read back and enforced by the gateway', async () => {
  const owner = await login(11)
  const {route,key} = await setupProject(owner)
  connectConsole(owner)
  const fields = new FormData()
  fields.set('threshold','1')
  fields.set('cooldown','60000')
  fields.set('probe','900')
  await saveRoutePolicy(route.id,'circuit',fields,owner.csrf)
  const origin = vi.fn(() => new Response('fixture failure',{status:502}))
  const call = () => gateway.request('https://gateway.example/g/shop/items',
    {headers:{Authorization:'Bearer '+key.secret}}, {...env,DEMO:{fetch:origin}})
  expect((await call()).status).toBe(502)
  expect((await call()).status).toBe(503)
  expect(origin).toHaveBeenCalledTimes(1)
  fields.set('capacity','4')
  fields.set('refill','0.125')
  fields.set('quota','1')
  await saveRoutePolicy(route.id,'rate',fields,owner.csrf)
  expect(await consoleRequest('/api/routes/'+route.id+'/policies')).toMatchObject({
    rate:{capacity:4,refillMilliTokensPerSecond:125,dailyQuota:1},circuit:{threshold:1,cooldownMs:60000,probeTimeoutMs:900},
  })
  expect((await call()).status).toBe(503)
  const limited = await call()
  expect(limited.status).toBe(429)
  expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
})

test('owners read sampled hourly counts and stable timestamp-tied log pages',async()=>{
  const owner=await login(11)
  const other=await login(22)
  const {prefix,route,project}=await setupProject(owner)
  const now=Date.now()
  const ids=[crypto.randomUUID(),crypto.randomUUID()].sort().reverse()
  const insert=sql.prepare("INSERT INTO request_events VALUES (?,?,?,?,'trace','GET',200,10,'HIT','cache',0.1)")
  for(const id of ids) insert.run(project.id,id,route.id,now)
  const page=await (await request(prefix+'/logs?limit=1','GET',owner)).json()
  expect(page.rows.map(r=>r.event_id)).toEqual(ids.slice(0,1))
  const rest=await (await request(prefix+'/logs?limit=1&after='+page.nextCursor,'GET',owner)).json()
  expect(rest.rows.map(r=>r.event_id)).toEqual(ids.slice(1))
  expect(rest.nextCursor).toBeNull()
  const metrics=await (await request(prefix+'/metrics','GET',owner)).json()
  expect(metrics.coverage).toBe('sampled')
  expect(metrics.rows).toMatchObject([{sample_count:2,total_duration_ms:20,cache_hits:2}])
  for(const path of ['/logs','/metrics']) expect((await request(prefix+path,'GET',other)).status).toBe(404)
  for(const path of ['/logs?limit=51','/logs?after=bad','/metrics?hours=169']) {
    expect((await request(prefix+path,'GET',owner)).status).toBe(400)
  }
})

test.each(['HEAD', 'PUT', 'PATCH', 'DELETE'])('%s uses an independent scope and preserves the method through analytics', async method => {
  const owner = await login(11)
  const {prefix, upstream, key} = await setupProject(owner)
  const calls = []
  env.DEMO = {fetch: req => {
    calls.push(req.clone())
    return demo.fetch(req)
  }}
  const pending = []
  const messages = []
  const send = secret => gateway.request('https://gateway.example/g/shop/items?q=1', {
    method, headers:{authorization:'Bearer ' + secret},
    body:method === 'HEAD' ? undefined : 'fixture'
  }, env, {waitUntil:task => pending.push(task)})
  expect((await send(key.secret)).status).toBe(404)
  const route = await create(owner,prefix+'/routes',{method,prefix:'/items',enabled:true,upstreamIds:[upstream.id]})
  expect((await send(key.secret)).status).toBe(403)
  const scoped = await create(owner,prefix+'/keys',{routeIds:[route.id]})
  env.ANALYTICS_QUEUE = {send:async message => { messages.push(message) }}
  const random = vi.spyOn(Math,'random').mockReturnValue(0)
  try {
    const response = await send(scoped.secret)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-gatekeeper-cache')).toBe('BYPASS')
    if (method === 'HEAD') expect(response.body).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe(method)
    expect(calls[0].url).toBe('https://demo.internal/products?q=1')
    expect(await calls[0].text()).toBe(method === 'HEAD' ? '' : 'fixture')
    await Promise.all(pending)
    expect(decodeEnvelope(messages[0], Date.now()).events[0].attributes).toMatchObject({method,route_id:route.id})
  } finally { random.mockRestore() }
})

test('unsupported methods are rejected before forwarding', async () => {
  const result = await gateway.request('https://gateway.example/g/shop/items',{method:'OPTIONS'},env)
  expect(result.status).toBe(405)
  expect(result.headers.get('allow')).toBe('GET, HEAD, POST, PUT, PATCH, DELETE')
})

test('method edits require revocation and never carry GET cache approval to writes', async () => {
  const owner = await login(11)
  const {route,key} = await setupProject(owner)
  const path = '/api/routes/'+route.id
  const policy = {enabled:true,publicContract:true,ttlSeconds:45}
  expect((await request(path+'/cache-policy','PUT',owner,policy)).status).toBe(204)
  expect((await request(path,'PATCH',owner,{method:'DELETE'})).status).toBe(409)
  expect(sql.prepare('SELECT method,config_version FROM routes').get()).toMatchObject({method:'GET',config_version:2})
  expect(sql.prepare("SELECT count(*) n FROM audit_logs WHERE action='route.edit'").get().n).toBe(0)
  await request('/api/keys/'+key.id,'DELETE',owner)
  expect((await request(path,'PATCH',owner,{method:'DELETE'})).status).toBe(200)
  expect((await request(path+'/cache-policy','PUT',owner,policy)).status).toBe(400)
  expect(sql.prepare('SELECT enabled,public_contract,ttl_s FROM cache_policies').get())
    .toMatchObject({enabled:0,public_contract:0,ttl_s:45})
  expect(sql.prepare('SELECT config_version FROM routes').get().config_version).toBe(3)
})

test('only affected routes lose public approval after changes to the served data', async () => {
  const owner = await login(11)
  const {prefix,route,upstream} = await setupProject(owner)
  const second = await create(owner,prefix+'/upstreams',{approvedOriginId:'bound-demo',basePath:'/other',enabled:true})
  const other = await create(owner,prefix+'/routes',{method:'GET',prefix:'/other',enabled:true,upstreamIds:[second.id]})
  const path = '/api/routes/'+route.id
  const originPath = '/api/upstreams/'+upstream.id
  const approve = async id => expect((await request('/api/routes/'+id+'/cache-policy','PUT',owner,
    {enabled:true,publicContract:true,ttlSeconds:60})).status).toBe(204)
  const check = (id,value) => expect(sql.prepare('SELECT * FROM cache_policies WHERE route_id=?').get(id))
    .toMatchObject({enabled:value,public_contract:value,ttl_s:60})
  await approve(other.id)
  for (const [target,change] of [[originPath,{basePath:'/changed'}],[path,{prefix:'/new'}],[path,{upstreamIds:[second.id]}]]) {
    await approve(route.id)
    expect((await request(originPath,'PATCH',owner,{timeoutMs:1000})).status).toBe(200)
    check(route.id,1)
    expect((await request(target,'PATCH',owner,change)).status).toBe(200)
    check(route.id,0)
    check(other.id,1)
  }
})
