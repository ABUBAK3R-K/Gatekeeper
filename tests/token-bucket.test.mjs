import { expect, test } from 'vitest'
import { evaluateBucket } from '../packages/core/src/token-bucket.ts'

const policy = { capacity: 2, refillMilliTokensPerSecond: 500, version: 1 }

test('allows a full initial burst, charges exact cost and retains fractional refill on denial', () => {
  const empty = evaluateBucket(null, policy, 0, 2)
  expect(empty.allowed).toBe(true)
  const denied = evaluateBucket(empty.state, policy, 500)
  expect(denied.allowed).toBe(false)
  expect(denied.retryAfterSeconds).toBe(2)
  expect(denied.state.balanceUnits).toBe(250000)
  expect(evaluateBucket(denied.state, policy, 2000).state.balanceUnits).toBe(0)
})

test('small elapsed intervals produce the same refill as a single interval after restoring state', () => {
  const slow = { ...policy, refillMilliTokensPerSecond: 1 }
  const empty = evaluateBucket(null, slow, 0, 2)
  let state = JSON.parse(JSON.stringify(empty.state))
  for (let ms = 1; ms <= 1000; ms++) state = evaluateBucket(state, slow, ms).state
  expect(state).toEqual(evaluateBucket(empty.state, slow, 1000).state)
  expect(state.balanceUnits).toBe(1000)
})

test('a backwards clock neither refills twice nor understates the next retry', () => {
  const empty = evaluateBucket(null, policy, 5000, 2)
  const denied = evaluateBucket(empty.state, policy, 3000)
  expect(denied.retryAfterSeconds).toBe(4)
  expect(denied.state).toEqual(empty.state)
  expect(evaluateBucket(denied.state, policy, 7000).allowed).toBe(true)
})

test('caps long-idle refill and clamps persisted balance after a policy change', () => {
  const initial = evaluateBucket(null, policy, 0)
  const refilled = evaluateBucket(initial.state, policy, 1_000_000_000_000)
  expect(refilled.state.balanceUnits).toBe(1000000)
  const changed = { ...policy, capacity: 1, version: 2 }
  expect(evaluateBucket(initial.state, changed, 5000).state.balanceUnits).toBe(0)
  const empty = evaluateBucket(null, policy, 0, 2)
  expect(evaluateBucket(empty.state, changed, 5000).allowed).toBe(false)
  expect(() => evaluateBucket({ ...empty.state, policyVersion: 3 }, changed, 5000)).toThrow()
})

test('disabled refill never restores tokens and has no finite retry interval', () => {
  const fixed = { capacity: 100, refillMilliTokensPerSecond: 0, version: 1 }
  let state = null
  let admitted = 0
  for (let tick = 0; tick < 200; tick++) {
    const decision = evaluateBucket(state, fixed, tick)
    state = decision.state
    if (decision.allowed) admitted++
    else expect(decision.retryAfterSeconds).toBeNull()
  }
  expect(admitted).toBe(100)
})

test('rejects invalid policy, cost and persisted state', () => {
  expect(() => evaluateBucket(null, policy, 0, 3)).toThrow()
  expect(() => evaluateBucket(null, { ...policy, refillMilliTokensPerSecond: -1 }, 0)).toThrow()
  expect(() => evaluateBucket(null, { ...policy, capacity: Number.MAX_SAFE_INTEGER }, 0)).toThrow()
  expect(() => evaluateBucket({ balanceUnits: NaN, lastRefillMs: 0, policyVersion: 1 }, policy, 1)).toThrow()
})
