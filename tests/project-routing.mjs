import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { matchRoute } from '../apps/gateway/src/match-route.ts'
import { lookupRoute } from '../apps/gateway/src/route-store.ts'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const routes = [
  { id: 'root', projectId: 'a', method: 'GET', prefix: '/', configVersion: 1 },
  { id: 'products', projectId: 'a', method: 'GET', prefix: '/products', configVersion: 1 },
  { id: 'sale', projectId: 'a', method: 'GET', prefix: '/products/sale', configVersion: 2 },
  { id: 'create', projectId: 'a', method: 'POST', prefix: '/products', configVersion: 1 },
]

function upgradedDatabase() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(read('migrations/0001_demo_routes.sql'))
  db.exec(read('seeds/demo.sql'))
  db.exec(read('migrations/0002_project_routing.sql'))
  db.exec(`
    INSERT INTO users VALUES ('owner', '123', 'Test Owner', 0);
    INSERT INTO projects (id, slug, owner_id, created_at) VALUES
      ('a','shop','owner',0), ('b','books','owner',0);
    INSERT INTO approved_origins (id, service_binding, operator_enabled) VALUES ('origin','DEMO',1);
    INSERT INTO upstreams (id, project_id, approved_origin_id) VALUES
      ('local','a','origin'), ('other','b','origin');
  `)
  const insert = db.prepare('INSERT INTO routes (id,project_id,method,prefix,config_version,enabled) VALUES (?,?,?,?,?,1)')
  for (const r of routes) insert.run(r.id,r.projectId,r.method,r.prefix,r.configVersion)
  insert.run('books-products','b','GET','/products',1)
  return db
}

export function projectRoutingTests(test) {
  test('match is independent of row order and respects segment and method boundaries', () => {
    for (const candidates of [routes, [...routes].reverse()]) {
      for (const [method, path, id] of [
        ['GET','/','root'], ['GET','/products-old','root'], ['GET','/products/','products'],
        ['GET','/products/42','products'], ['GET','/products/sale','sale'],
        ['GET','/%70roducts/sale/item','sale'], ['POST','/products/sale','create'],
        ['HEAD','/products',undefined],
      ]) assert.equal(matchRoute(candidates,method,path)?.id,id)
    }
  })

  test('ambiguous or malformed paths cannot fall through to the root route', () => {
    for (const path of ['products', '//products', '/a%2Fb', '/a%5Cb', '/a%252fb',
      '/%2e%2e/products', '/a/./b', '/a%00', '/%ff', '/%zz', '/x?y', '/x#y']) {
      assert.equal(matchRoute(routes,'GET',path),null,path)
    }
  })

  test('G0 upgrades in place and duplicate routes and noncanonical prefixes are rejected', () => {
    const db = upgradedDatabase()
    try {
      assert.equal(db.prepare('SELECT enabled FROM demo_routes').get().enabled,1)
      const insert = db.prepare("INSERT INTO routes (id,project_id,method,prefix) VALUES ('new','a','GET',?)")
      assert.throws(() => insert.run('/products'), /UNIQUE/)
      for (const path of ['/products/', '/a//b', '/a/..', '/%70roducts']) {
        assert.throws(() => insert.run(path), /CHECK/)
      }
    } finally { db.close() }
  })

  test('both ends of a route-upstream relationship must belong to the stated project', () => {
    const db = upgradedDatabase()
    try {
      const link = db.prepare('INSERT INTO route_upstreams (project_id,route_id,upstream_id) VALUES (?,?,?)')
      link.run('a','products','local')
      assert.throws(() => link.run('a','products','other'), /FOREIGN KEY/)
      assert.throws(() => link.run('b','products','other'), /FOREIGN KEY/)
      assert.throws(() => db.exec("UPDATE upstreams SET approved_origin_id='missing'"), /FOREIGN KEY/)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally { db.close() }
  })

  test('D1 query scopes matches by project, method, project status and route enablement', async () => {
    const db = upgradedDatabase()
    const adapter = { prepare: sql => ({ bind: (...args) => ({
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    }) }) }
    const lookup = (slug,method = 'GET') => lookupRoute(adapter,slug,method,'/products/sale')
    try {
      assert.deepEqual({ ...await lookup('shop') }, routes[2])
      assert.equal((await lookup('shop','POST')).id,'create')
      assert.equal((await lookup('books')).id,'books-products')
      assert.equal(await lookup("shop' OR 1=1 --"),null)
      db.exec("UPDATE routes SET enabled=0 WHERE id='sale'")
      assert.equal((await lookup('shop')).id,'products')
      db.exec("UPDATE projects SET status='archived' WHERE id='a'")
      assert.equal(await lookup('shop'),null)
      assert.equal((await lookup('books')).projectId,'b')
    } finally { db.close() }
  })
}
