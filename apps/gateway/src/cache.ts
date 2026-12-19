import type { Route } from './match-route.ts'

type EdgeCache = Pick<Cache,'match'|'put'>
type CacheStatus = 'HIT'|'MISS'|'BYPASS'
export interface CacheEntry { store: EdgeCache; key: Request; ttl: number }

// Forwarded representation headers must either be keyed or cause a bypass.
const dimensions = ['accept','accept-language','accept-encoding','user-agent']
export async function cacheEntry(req:Request, route:Route, ttl:number | null, destinations:string): Promise<CacheEntry | null> {
  if (req.method !== 'GET' || !ttl) return null
  let eligible = true
  req.headers.forEach((_,name) => {
    if (name !== 'authorization' && name !== 'host' && !name.startsWith('cf-') && !dimensions.includes(name)) eligible = false
  })
  if (!eligible) return null
  try {
    const store = (globalThis.caches as CacheStorage & {default?:EdgeCache})?.default
    if (!store) return null
    const url = new URL(req.url)
    const fields = [route.projectId,route.id,route.configVersion,destinations,url.pathname,url.search,
      ...dimensions.map(name => req.headers.get(name))]
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(fields)))
    const hash = Array.from(new Uint8Array(digest),n => n.toString(16).padStart(2,'0')).join('')
    return {store,key:new Request(url.origin + '/.gatekeeper-cache/v1/' + hash),ttl}
  } catch { return null }
}

export async function cached(entry:CacheEntry | null) {
  try { return entry ? await entry.store.match(entry.key) : undefined }
  catch { return undefined }
}

function sharedTtl(res:Response, limit:number) {
  const h = res.headers
  if (res.status !== 200 || ['set-cookie','expires','connection','content-range','content-encoding',
    'cdn-cache-control','cloudflare-cdn-cache-control','surrogate-control','pragma'].some(name => h.has(name))) return 0
  if ((h.get('vary') ?? '').toLowerCase().split(',').some(v => v.trim() && !dimensions.includes(v.trim()))) return 0
  let ttl = limit
  for (const directive of (h.get('cache-control') ?? '').toLowerCase().split(',')) {
    const value = directive.trim()
    if (!value || value === 'public' || value === 'must-revalidate') continue
    const age = /^(?:s-maxage|max-age)=(\d+)$/.exec(value)
    if (!age) return 0
    ttl = Math.min(ttl,Number(age[1]))
  }
  const age = h.get('age') ?? '0'
  if (!/^\d+$/.test(age)) return 0
  const date = h.get('date')
  const apparentAge = date === null ? 0 : Math.max(0,Math.ceil((Date.now()-Date.parse(date))/1000))
  return Math.max(0,ttl-Math.max(apparentAge,Number(age)))
}

export async function remember(entry:CacheEntry | null, origin:Response, headers:Headers): Promise<CacheStatus> {
  if (!entry) return 'BYPASS'
  const ttl = sharedTtl(origin,entry.ttl)
  const limit = 64 * 1024
  if (!ttl || origin.headers.get('content-type')?.startsWith('text/event-stream') ||
      Number(origin.headers.get('content-length')) > limit) return 'BYPASS'
  try {
    // Stop reading the clone at the first oversized chunk. The client keeps the original stream.
    const copy = origin.clone()
    const reader = copy.body?.getReader()
    const buffer = new Uint8Array(limit)
    let length = 0
    if (reader) {
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        void reader.cancel().catch(() => {})
      },1000)
      try {
        while (true) {
          const {done,value} = await reader.read()
          if (done) break
          if (length + value.byteLength > limit) {
            void reader.cancel().catch(() => {})
            return 'BYPASS'
          }
          buffer.set(value,length)
          length += value.byteLength
        }
      } finally { clearTimeout(timer); reader.releaseLock() }
      if (timedOut) return 'BYPASS'
    }
    const stored = new Headers(headers)
    stored.delete('age')
    stored.delete('date')
    stored.delete('vary') // Supported dimensions are already included in the synthetic key.
    stored.set('cache-control','public, max-age=' + ttl)
    await entry.store.put(entry.key,new Response(buffer.subarray(0,length),{headers:stored}))
    return 'MISS'
  } catch { return 'BYPASS' }
}

export function clientResponse(response:Response, headers:Headers, id:string, status:CacheStatus) {
  const outgoing = new Headers(headers)
  outgoing.set('cache-control','no-store')
  outgoing.set('x-request-id',id)
  outgoing.set('x-gatekeeper-cache',status)
  return new Response(response.body,{status:response.status,headers:outgoing})
}
