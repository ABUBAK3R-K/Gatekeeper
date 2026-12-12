import { expect,test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { ProjectPolicyState } from '../apps/gateway/src/policy-state.ts'
import { storage } from './policy-storage.mjs'

const policy = {threshold:3,cooldownMs:30000,probeTimeoutMs:5000}
const input = {routeId:'route',upstreamIds:['a'],policy}

test('circuit generations isolate late results, competing probes and expired leases', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const state = new ProjectPolicyState({storage:storage(db)})
    const first = state.select(input,0)
    for (let i=0;i<3;i++) state.complete({ticket:state.select(input,0),failed:true,policy},0)
    state.complete({ticket:first,failed:false,policy},1)
    expect(state.select(input,29999)).toBeNull()
    const probe = state.select(input,30000)
    expect(state.select(input,30000)).toBeNull()
    state.complete({ticket:probe,failed:false,policy},35000)
    const replacement = state.select(input,35000)
    expect(replacement.generation).toBeGreaterThan(probe.generation)
    state.complete({ticket:probe,failed:false,policy},35001)
    expect(state.select(input,35001)).toBeNull()
    state.complete({ticket:replacement,failed:true,policy},35002)
    expect(state.select(input,65001)).toBeNull()
    const recovery = state.select(input,65002)
    state.complete({ticket:recovery,failed:false,policy},65003)
    expect(state.select(input,65003)).not.toBeNull()
    expect(state.select(input,65003)).not.toBeNull()
  } finally {db.close()}
})

test('round robin survives reconstruction and skips only unavailable origins', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const options = {...input,upstreamIds:['a','b']}
    const first = new ProjectPolicyState({storage:storage(db)})
    expect(first.select(options,0).upstreamId).toBe('a')
    const next = new ProjectPolicyState({storage:storage(db)})
    expect(next.select(options,0).upstreamId).toBe('b')
    const ticket = next.select(options,0)
    next.complete({ticket,failed:true,policy:{...policy,threshold:1}},0)
    expect(next.select(options,1).upstreamId).toBe('b')
    expect(next.select(options,2).upstreamId).toBe('b')
  } finally {db.close()}
})
