import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import gateway from '../apps/gateway/src/index.ts'
import origin from '../examples/demo-upstream/src/index.ts'

const migration = readFileSync(new URL('../migrations/0001_demo_routes.sql', import.meta.url), 'utf8')
const seed = readFileSync(new URL('../seeds/demo.sql', import.meta.url), 'utf8')

export function foundationTests(test) {
  function fixture() {
    const db = new DatabaseSync(':memory:')
    db.exec(migration)
    db.exec(readFileSync(new URL('../migrations/0002_project_routing.sql', import.meta.url), 'utf8'))
    const calls = []
    const env = {
      DB: { prepare: sql => ({ bind: (...args) => ({
        first: async () => db.prepare(sql).get(...args),
        all: async () => ({ results: db.prepare(sql).all(...args) }),
      }) }) },
      DEMO: { fetch: request => {
        calls.push(request)
        return origin.fetch(request)
      } },
    }
    const call = (path = '/g/demo/products', init) =>
      gateway.fetch(new Request('https://gateway.example' + path, init), env)
    return { db, env, calls, call }
  }

  test('health remains available without bindings', async () => {
    const res = await gateway.request('/health')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { status: 'ok' })
  })

  test('seeded route reaches the owned Worker with a fresh request', async () => {
    const { db, calls, call } = fixture()
    db.exec(seed)
    const res = await call('/g/demo/products?url=https://other.example', {
      headers: { Authorization: 'Bearer example', Cookie: 'sid=example' },
    })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).products[0].id, 'demo-1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://demo.internal/products')
    assert.deepEqual([...calls[0].headers], [])
    assert.equal(calls[0].redirect, 'manual')
    db.close()
  })

  test('empty migration and disabled route deny access, including after reseed', async () => {
    const { db, calls, call } = fixture()
    assert.equal((await call()).status, 404)
    db.exec(seed)
    db.exec('UPDATE demo_routes SET enabled = 0')
    db.exec(seed)
    assert.equal((await call()).status, 404)
    assert.equal(calls.length, 0)
    assert.throws(() => db.exec("UPDATE demo_routes SET binding = 'OTHER'"), /CHECK/)
    db.close()
  })

  test('unmatched paths and methods never reach the origin', async () => {
    const { db, calls, call } = fixture()
    db.exec(seed)
    for (const path of ['/g/other/products', '/g/demo/products/extra', '/g/demo/products%2Fextra', '/g/demo/%70roducts']) {
      assert.equal((await call(path)).status, 404)
    }
    for (const method of ['POST', 'HEAD']) {
      const res = await call(undefined, { method })
      assert.equal(res.status, 405)
      assert.equal(res.headers.get('allow'), 'GET')
    }
    assert.equal(calls.length, 0)
    db.close()
  })

  test('database outage fails closed with a correlated error', async () => {
    const { db, calls, call } = fixture()
    db.close()
    const res = await call()
    const { error } = await res.json()
    assert.equal(res.status, 503)
    assert.equal(error.code, 'CONFIG_UNAVAILABLE')
    assert.ok(error.requestId)
    assert.equal(error.requestId, res.headers.get('x-request-id'))
    assert.equal(calls.length, 0)
  })

  test('redirects and service errors produce sanitized upstream errors', async () => {
    const { db, env, call } = fixture()
    db.exec(seed)
    for (const fetch of [
      async () => Response.redirect('https://other.example'),
      async () => { throw Error('private diagnostics') },
    ]) {
      env.DEMO.fetch = fetch
      const res = await call()
      assert.equal(res.status, 502)
      assert.equal(res.headers.get('location'), null)
      assert.equal((await res.json()).error.message, 'Demo origin unavailable.')
    }
    db.close()
  })
}
