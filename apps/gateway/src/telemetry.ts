import type { RouteMethod } from '../../../packages/core/src/route-methods.ts'
import type { Bindings } from './index.ts'
import { dayMs,successRate,type Envelope,type Source } from '../../../packages/telemetry/src/envelope.ts'

export interface AnalyticsQueue {send(text:string,options:{contentType:'text'}):Promise<void>}
export interface EventContext {projectId:string;routeId:string;method:RouteMethod;source:Source}

export async function emitRequest(env:Bindings,context:EventContext,id:string,started:number,response:Response) {
  const queue = env.ANALYTICS_QUEUE
  const error = response.status >= 400
  if (!queue || (!error && Math.random() >= successRate)) return
  const now = Date.now()
  const state = response.headers.get('X-Gatekeeper-Cache')
  const envelope:Envelope = {schema_version:1,events:[{
    id,type:'request',service:'gatekeeper-gateway',timestamp_ms:now,trace_id:id.replaceAll('-',''),
    attributes:{
      project_id:context.projectId,route_id:context.routeId,method:context.method,status:response.status,
      duration_ms:Math.min(dayMs,Math.max(0,now-started)),cache_state:state==='HIT'||state==='MISS'?state:'BYPASS',
      source:context.source,sample_rate:error?1:successRate,
    },
  }]}
  // Project churn cannot bypass the deployment-wide limit. Reserve before sending and never refund.
  const ns = env.POLICY_STATE
  const budget = ns.get(ns.idFromName('analytics:daily-budget'))
  const reservation = await budget.fetch(new Request('https://policy.internal/telemetry-budget',{
    method:'POST',body:JSON.stringify({error}),
  }))
  if (reservation.ok && await reservation.json() === true) await queue.send(JSON.stringify(envelope),{contentType:'text'})
}
