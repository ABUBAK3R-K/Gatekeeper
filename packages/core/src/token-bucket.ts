// One milli-token per second equals one micro-token per millisecond.
export const unitsPerToken = 1_000_000

export interface BucketPolicy {
  capacity: number
  refillMilliTokensPerSecond: number
  version: number
}

export interface BucketState {
  balanceUnits: number
  lastRefillMs: number
  policyVersion: number
}

function requireInteger(value: number, minimum: number, label: string) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError(label)
}

// The caller supplies the clock and persists the result inside the admission transaction.
export function evaluateBucket(previous: Readonly<BucketState> | null, policy: Readonly<BucketPolicy>,
  nowMs: number, cost = 1) {
  requireInteger(policy.capacity, 1, 'Invalid capacity')
  requireInteger(policy.version, 1, 'Invalid policy version')
  requireInteger(policy.refillMilliTokensPerSecond, 0, 'Invalid refill rate')
  requireInteger(nowMs, 0, 'Invalid timestamp')
  requireInteger(cost, 1, 'Invalid cost')
  const capacityUnits = policy.capacity * unitsPerToken
  requireInteger(capacityUnits, 1, 'Capacity exceeds fixed-point precision')
  if (cost > policy.capacity) throw new RangeError('Cost exceeds capacity')

  let balanceUnits = capacityUnits
  let lastRefillMs = nowMs
  const rate = policy.refillMilliTokensPerSecond
  if (previous) {
    requireInteger(previous.balanceUnits, 0, 'Invalid persisted balance')
    requireInteger(previous.lastRefillMs, 0, 'Invalid persisted timestamp')
    requireInteger(previous.policyVersion, 1, 'Invalid persisted version')
    if (previous.policyVersion > policy.version) throw new RangeError('Stale bucket policy')
    lastRefillMs = Math.max(nowMs, previous.lastRefillMs)
    balanceUnits = Math.min(previous.balanceUnits, capacityUnits)
    // No retroactive refill at a new rate when the change time is unknown.
    if (previous.policyVersion === policy.version && rate > 0) {
      const elapsed = lastRefillMs - previous.lastRefillMs
      const missing = capacityUnits - balanceUnits
      balanceUnits += elapsed >= Math.ceil(missing / rate) ? missing : elapsed * rate
    }
  }

  const costUnits = cost * unitsPerToken
  const allowed = balanceUnits >= costUnits
  let retryAfterSeconds: number | null = null
  if (allowed) {
    balanceUnits -= costUnits
  } else if (rate > 0) {
    const waitMs = Math.ceil((costUnits - balanceUnits) / rate)
    retryAfterSeconds = Math.ceil((lastRefillMs - nowMs + waitMs) / 1000)
  }
  return { allowed, retryAfterSeconds, state: { balanceUnits, lastRefillMs, policyVersion: policy.version } }
}
