export const defaultCircuit = { threshold: 3, cooldownMs: 30000, probeTimeoutMs: 5000 }
export const defaultCacheTtlSeconds = 30

export interface RatePolicy {
  capacity: number
  refillMilliTokensPerSecond: number
  dailyQuota: number | null
}

export interface RoutePolicies {
  configVersion: number
  rate: RatePolicy | null
  cache: { enabled: boolean; publicContract: boolean; ttlSeconds: number }
  circuit: typeof defaultCircuit
}
