import { isRouteMethod, type RouteMethod } from '../../core/src/route-methods.ts'

export const dayMs = 86400000
export const successRate = 0.1
export type Source = 'gateway'|'upstream'|'cache'
export type CacheState = 'HIT'|'MISS'|'BYPASS'
export interface RequestEvent {
  id:string; type:'request'; service:'gatekeeper-gateway'; timestamp_ms:number; trace_id:string
  attributes: {
    project_id:string; route_id:string; method:RouteMethod; status:number
    duration_ms:number; cache_state:CacheState; source:Source; sample_rate:number
  }
}
export interface Envelope {schema_version:1; events:RequestEvent[]}

function object(value:unknown): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function only(value:Record<string,unknown>, fields:string[]) {
  return Object.keys(value).every(k => fields.includes(k))
}
function identifier(value:unknown) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}
function integer(value:unknown,min:number,max:number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}
function event(value:unknown, now:number): value is RequestEvent {
  if (!object(value) || !only(value,['id','type','service','timestamp_ms','trace_id','attributes'])) return false
  const a = value.attributes
  if (!object(a) || !only(a,['project_id','route_id','method','status','duration_ms','cache_state','source','sample_rate'])) return false
  return typeof value.id === 'string' && /^[a-f0-9-]{36}$/.test(value.id) &&
    value.type === 'request' && value.service === 'gatekeeper-gateway' &&
    integer(value.timestamp_ms,0,now+60000) &&
    typeof value.trace_id === 'string' && /^[a-f0-9]{32}$/.test(value.trace_id) &&
    identifier(a.project_id) && identifier(a.route_id) && isRouteMethod(a.method) &&
    integer(a.status,100,599) && integer(a.duration_ms,0,dayMs) &&
    (a.cache_state === 'HIT' || a.cache_state === 'MISS' || a.cache_state === 'BYPASS') &&
    (a.source === 'upstream' || a.source === 'gateway' || a.source === 'cache') &&
    a.sample_rate === (a.status >= 400 ? 1 : successRate)
}

export function decodeEnvelope(text:unknown,now:number): Envelope|null {
  if (typeof text !== 'string' || text.length>16384 || new TextEncoder().encode(text).length>16384) return null
  let data:unknown
  try {data=JSON.parse(text)} catch {return null}
  if (!object(data) || !only(data,['schema_version','events']) || data.schema_version!==1 ||
    !Array.isArray(data.events) || data.events.length<1 || data.events.length>20 ||
    !data.events.every(item => event(item,now))) return null
  return {schema_version:1,events:data.events}
}
