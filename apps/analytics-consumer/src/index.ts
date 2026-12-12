import type { Database } from '../../gateway/src/keys.ts'
import { dayMs, decodeEnvelope } from '../../../packages/telemetry/src/envelope.ts'

interface Message { body:unknown; ack():void; retry():void }
type Env = {DB:Database}

export default {
  async queue(batch:{messages:Message[]}, env:Env) {
    for (const message of batch.messages) {
      const now = Date.now()
      const envelope = decodeEnvelope(message.body,now)
      if (!envelope) {
        // Record only the rejection count; never retain malformed payloads or send them to the DLQ.
        try {
          await env.DB.prepare(`INSERT INTO telemetry_rejections VALUES (?,1)
            ON CONFLICT(day) DO UPDATE SET deliveries=deliveries+1`).bind(Math.floor(now/dayMs)).run()
        } catch { /* Rejection statistics are best effort. */ }
        message.ack()
        continue
      }
      try {
        const insert = env.DB.prepare(`INSERT INTO request_events
          (project_id,event_id,route_id,ts,trace_id,method,status,duration_ms,cache_state,source,sample_rate)
          SELECT project_id,?,id,?,?,?,?,?,?,?,? FROM routes WHERE project_id=? AND id=?
          ON CONFLICT(project_id,event_id) DO NOTHING`)
        const writes = envelope.events.filter(e => e.timestamp_ms > now-7*dayMs).map(e => {
          const a=e.attributes
          return insert.bind(e.id,e.timestamp_ms,e.trace_id,a.method,a.status,a.duration_ms,a.cache_state,
            a.source,a.sample_rate,a.project_id,a.route_id)
        })
        if (writes.length) await env.DB.batch(writes)
        message.ack()
      } catch { message.retry() }
    }
  },
  async scheduled(_controller:unknown, env:Env) {
    const now=Date.now()
    await env.DB.batch([
      env.DB.prepare('DELETE FROM request_events WHERE rowid IN (SELECT rowid FROM request_events WHERE ts<=? ORDER BY ts LIMIT 100)')
        .bind(now-7*dayMs),
      env.DB.prepare('DELETE FROM hourly_metrics WHERE rowid IN (SELECT rowid FROM hourly_metrics WHERE hour<? ORDER BY hour LIMIT 100)')
        .bind(Math.floor((now-30*dayMs)/3600000)*3600000),
      env.DB.prepare('DELETE FROM telemetry_rejections WHERE day<?').bind(Math.floor(now/dayMs)-30),
    ])
  },
}
