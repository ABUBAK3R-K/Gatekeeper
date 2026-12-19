import { afterEach,expect,test,vi } from 'vitest'
import { cacheEntry,cached,remember } from '../apps/gateway/src/cache.ts'

const route = {projectId:'p',id:'r',configVersion:1}
function entry(url = '/items?a=1&b=2', overrides = {},headers = {}) {
  return cacheEntry(new Request('https://gateway.example'+url,{headers}),{...route,...overrides},30,'demo')
}
afterEach(() => vi.unstubAllGlobals())

test('cache keys partition project, route, version, raw query order and representation',async () => {
  vi.stubGlobal('caches',{default:{}})
  const base = await entry()
  for (const args of [[undefined,{projectId:'q'}],[undefined,{id:'other'}],[undefined,{configVersion:2}],
      ['/items?b=2&a=1'],[undefined,{}, {accept:'text/plain'}]]) {
    expect((await entry(...args)).key.url).not.toBe(base.key.url)
  }
  expect((await entry(undefined,{}, {authorization:'Bearer secret'})).key.url).toBe(base.key.url)
  expect(base.key.headers.has('authorization')).toBe(false)
  expect(await entry(undefined,{}, {cookie:'session=value'})).toBeNull()
  expect(await entry(undefined,{}, {'x-user-id':'x'})).toBeNull()
})

test('response privacy, unsupported variation, oversized streams and cache faults bypass storage',async () => {
  const put = vi.fn()
  vi.stubGlobal('caches',{default:{put,match:()=>{throw Error('cache fault')}}})
  const slot = await entry()
  for (const headers of [{'set-cookie':'s=x'},{vary:'cookie'},{'cache-control':'private, max-age=30'},
      {'cache-control':'no-store'},{'cache-control':'no-cache'},{'cache-control':'max-age=0'}]) {
    expect(await remember(slot,new Response('x',{headers}),new Headers())).toBe('BYPASS')
  }
  const large = new Response(new Uint8Array(65537))
  expect(await remember(slot,large,new Headers())).toBe('BYPASS')
  expect((await large.arrayBuffer()).byteLength).toBe(65537)
  expect(put).not.toHaveBeenCalled()
  expect(await cached(slot)).toBeUndefined()
  put.mockRejectedValueOnce(Error('offline'))
  expect(await remember(slot,new Response('x'),new Headers())).toBe('BYPASS')
})

test('freshness is bounded by the route TTL and the remaining upstream lifetime',async () => {
  const put = vi.fn()
  vi.stubGlobal('caches',{default:{put}})
  const response = new Response('fixture',{headers:{'cache-control':'public,max-age=20',age:'4'}})
  expect(await remember(await entry(),response,response.headers)).toBe('MISS')
  const stored = put.mock.calls[0][1]
  expect(stored.headers.get('cache-control')).toBe('public, max-age=16')
  expect(await stored.text()).toBe('fixture')
})

test('a slow open stream bypasses storage and still delivers the complete client response',async () => {
  const put = vi.fn()
  vi.stubGlobal('caches',{default:{put}})
  let stream
  const origin = new Response(new ReadableStream({ start(controller) {
    stream = controller
    controller.enqueue(new Uint8Array([1]))
  }}))
  try {
    expect(await remember(await entry(),origin,origin.headers)).toBe('BYPASS')
    expect(put).not.toHaveBeenCalled()
    stream.enqueue(new Uint8Array([2]))
  } finally { stream.close() }
  expect([...new Uint8Array(await origin.arrayBuffer())]).toEqual([1,2])
})
