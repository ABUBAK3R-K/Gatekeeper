import { expect,test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectPolicyState } from '../apps/gateway/src/policy-state.ts'
import { storage } from './policy-storage.mjs'

const input = { keyId:'a', routeId:'r', keyPolicy:{capacity:2,refillMilliTokensPerSecond:1000,version:1},
  routePolicy:{capacity:1,refillMilliTokensPerSecond:1000,version:1,dailyQuota:1} }

test('multi-bucket denial preserves tokens, returns the longest wait and rolls over at UTC midnight', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const coordinator = new ProjectPolicyState({storage:storage(db)})
    const now = 86400000 - 2000
    expect(coordinator.admit(input,now).allowed).toBe(true)
    expect(coordinator.admit({...input,keyId:'b'},now)).toEqual({allowed:false,retryAfterSeconds:2})
    expect(db.prepare("SELECT balanceUnits FROM buckets WHERE identity='key/b'").get().balanceUnits).toBe(2000000)
    expect(coordinator.admit(input,86400000).allowed).toBe(true)
    expect(coordinator.admit(input,now).allowed).toBe(false)
    expect(db.prepare('SELECT count(*) n FROM quotas').get().n).toBe(1)
  } finally { db.close() }
})

test('a reopened file-backed SQLite object keeps the depleted bucket', async () => {
  const dir = mkdtempSync(join(tmpdir(),'gatekeeper-policy-'))
  const file = join(dir,'state.sqlite')
  const fixed = {...input,keyPolicy:{...input.keyPolicy,capacity:1,refillMilliTokensPerSecond:0},routePolicy:null}
  let db = new DatabaseSync(file)
  try {
    const coordinator = new ProjectPolicyState({storage:storage(db)})
    const response = await coordinator.fetch(new Request('https://policy.internal/admit',{
      method:'POST',body:JSON.stringify(fixed),
    }))
    expect((await response.json()).allowed).toBe(true)
    db.close()
    db = new DatabaseSync(file)
    expect(new ProjectPolicyState({storage:storage(db)}).admit(fixed,Date.now()).allowed).toBe(false)
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('a failed quota write rolls back both bucket charges', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const coordinator = new ProjectPolicyState({storage:storage(db)})
    db.exec("CREATE TRIGGER fail_quota BEFORE INSERT ON quotas BEGIN SELECT RAISE(ABORT,'unavailable'); END;")
    expect(() => coordinator.admit(input,1000)).toThrow(/unavailable/)
    expect(db.prepare('SELECT count(*) n FROM buckets').get().n).toBe(0)
    db.exec('DROP TRIGGER fail_quota')
    expect(coordinator.admit(input,1000).allowed).toBe(true)
    const revised = {...input,keyPolicy:{...input.keyPolicy,version:2,capacity:10}}
    expect(coordinator.admit(revised,1000).allowed).toBe(false)
    expect(db.prepare("SELECT balanceUnits,policyVersion FROM buckets WHERE identity='key/a'").get())
      .toMatchObject({balanceUnits:1000000,policyVersion:2})
  } finally { db.close() }
})

test('daily telemetry budget reserves error capacity, survives reconstruction, and resists clock rollback',()=>{
  const db = new DatabaseSync(':memory:')
  try {
    const state = new ProjectPolicyState({storage:storage(db)})
    const now = 86400000
    for(let i=0;i<400;i++) expect(state.reserveTelemetry(false,now)).toBe(true)
    expect(state.reserveTelemetry(false,now)).toBe(false)
    const restored = new ProjectPolicyState({storage:storage(db)})
    for(let i=0;i<100;i++) expect(restored.reserveTelemetry(true,now)).toBe(true)
    expect(restored.reserveTelemetry(true,now)).toBe(false)
    expect(restored.reserveTelemetry(true,now-1)).toBe(false)
    expect(restored.reserveTelemetry(false,now*2)).toBe(true)
  } finally {db.close()}
})
