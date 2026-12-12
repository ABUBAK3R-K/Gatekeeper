import {beforeEach,afterEach,expect,test} from 'vitest'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import consumer from '../apps/analytics-consumer/src/index.ts'
import {dayMs} from '../packages/telemetry/src/envelope.ts'

let sql,env
beforeEach(()=>{
  sql=new DatabaseSync(':memory:')
  for(const migration of ['0002_project_routing','0008_request_analytics']) {
    sql.exec(readFileSync(new URL('../migrations/'+migration+'.sql',import.meta.url),'utf8'))
  }
  sql.exec(`INSERT INTO users VALUES ('u','1','Owner',0);
    INSERT INTO projects VALUES ('p','shop','u','active',0);
    INSERT INTO routes (id,project_id,prefix,method) VALUES ('r','p','/','GET')`)
  env={DB:{
    prepare:query=>({bind:(...args)=>({run:()=>sql.prepare(query).run(...args)})}),
    batch:statements=>{
      sql.exec('BEGIN')
      try { for(const s of statements) s.run(); sql.exec('COMMIT') }
      catch(error){sql.exec('ROLLBACK'); throw error}
    },
  }}
})
afterEach(()=>sql.close())
function event(){
  return {id:crypto.randomUUID(),type:'request',service:'gatekeeper-gateway',timestamp_ms:Date.now(),
    trace_id:'a'.repeat(32),attributes:{project_id:'p',route_id:'r',method:'GET',status:200,
      duration_ms:12,cache_state:'MISS',source:'upstream',sample_rate:0.1}}
}
async function deliver(events){
  let outcome
  await consumer.queue({messages:[{body:JSON.stringify({schema_version:1,events}),
    ack:()=>{outcome='ack'},retry:()=>{outcome='retry'}}]},env)
  return outcome
}
test('redelivery and overlapping envelopes commit each event once',async ()=>{
  const a=event(), b=event()
  expect(await deliver([a,a])).toBe('ack')
  expect(await deliver([a,b])).toBe('ack')
  expect(sql.prepare('SELECT count,sum_ms FROM hourly_metrics').get()).toMatchObject({count:2,sum_ms:24})
})
test('a failed aggregate rolls back raw events and retries before acknowledgement',async ()=>{
  sql.exec("CREATE TRIGGER fail BEFORE INSERT ON hourly_metrics BEGIN SELECT RAISE(ABORT,'transient'); END")
  const a=event()
  expect(await deliver([a])).toBe('retry')
  expect(sql.prepare('SELECT count(*) n FROM request_events').get().n).toBe(0)
  sql.exec('DROP TRIGGER fail')
  expect(await deliver([a])).toBe('ack')
})
test('malformed or oversized messages leave only a rejection count',async ()=>{
  const a=event()
  a.attributes.headers={authorization:'private-marker'}
  for (const events of [[a],Array.from({length:21},event),[{...event(),extra:'x'.repeat(16384)}]]) {
    expect(await deliver(events)).toBe('ack')
  }
  expect(sql.prepare('SELECT deliveries FROM telemetry_rejections').get().deliveries).toBe(3)
  expect(sql.prepare('SELECT count(*) n FROM request_events').get().n).toBe(0)
})
test('retention preserves recent aggregates and old redeliveries cannot inflate them',async ()=>{
  const a=event()
  await deliver([a])
  const now=Date.now()
  sql.prepare('UPDATE request_events SET ts=?').run(now-8*dayMs)
  sql.prepare('UPDATE hourly_metrics SET hour=?').run(now-8*dayMs)
  await consumer.scheduled({},env)
  expect(sql.prepare('SELECT count(*) n FROM request_events').get().n).toBe(0)
  expect(await deliver([{...a,timestamp_ms:now-8*dayMs}])).toBe('ack')
  expect(sql.prepare('SELECT count FROM hourly_metrics').get().count).toBe(1)
  sql.prepare('UPDATE hourly_metrics SET hour=?').run(now-31*dayMs)
  await consumer.scheduled({},env)
  expect(sql.prepare('SELECT count(*) n FROM hourly_metrics').get().n).toBe(0)
})

test('1000 synthetic events remain exactly 1000 after replaying every envelope',async()=>{
  const hour=Math.floor(Date.now()/3600000)*3600000
  for(let group=0;group<50;group++) {
    const events=Array.from({length:20},()=>({...event(),timestamp_ms:hour}))
    expect(await deliver(events)).toBe('ack')
    expect(await deliver(events)).toBe('ack')
  }
  const wrongTenant=event()
  wrongTenant.attributes.project_id='other'
  expect(await deliver([wrongTenant])).toBe('ack')
  expect(sql.prepare('SELECT count(*) n FROM request_events').get().n).toBe(1000)
  expect(sql.prepare('SELECT count,sum_ms FROM hourly_metrics').all()).toMatchObject([{count:1000,sum_ms:12000}])
})
