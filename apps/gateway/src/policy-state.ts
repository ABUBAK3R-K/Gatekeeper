import { evaluateBucket, unitsPerToken, type BucketPolicy, type BucketState } from '../../../packages/core/src/token-bucket.ts'

interface SqlStorage {
  exec<T>(sql: string, ...values: (number | string)[]): { toArray(): T[] }
}
interface Storage {
  sql: SqlStorage
  transactionSync<T>(fn: () => T): T
}

export interface Admission {
  keyId: string
  keyPolicy: BucketPolicy
  routeId: string
  routePolicy: (BucketPolicy & { dailyQuota: number | null }) | null
}

const dayMs = 86400000

export interface CircuitPolicy {
  threshold: number
  cooldownMs: number
  probeTimeoutMs: number
}
interface CircuitRow {
  state: 'closed' | 'open' | 'half-open'
  failures: number
  generation: number
  untilMs: number
}
export interface Ticket { upstreamId: string; generation: number }
interface Selection {routeId:string; upstreamIds:string[]; policy:CircuitPolicy}
interface Completion {ticket:Ticket; failed:boolean; policy:CircuitPolicy}

export class ProjectPolicyState {
  private readonly storage: Storage

  constructor(ctx: { storage: Storage }) {
    this.storage = ctx.storage
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS buckets (
      identity TEXT PRIMARY KEY, balanceUnits INTEGER NOT NULL,
      lastRefillMs INTEGER NOT NULL, policyVersion INTEGER NOT NULL)`)
    // Keep a single UTC day per quota, replacing yesterday on the next success.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS quotas (
      routeId TEXT PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL)`)
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS circuits (
      id TEXT PRIMARY KEY,state TEXT NOT NULL,failures INTEGER NOT NULL,generation INTEGER NOT NULL,untilMs INTEGER NOT NULL)`)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS routing_counters (routeId TEXT PRIMARY KEY,cursor INTEGER NOT NULL)')
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS telemetry_budget (id INTEGER PRIMARY KEY,day INTEGER NOT NULL,used INTEGER NOT NULL)')
  }

  async fetch(request: Request) {
    if (request.method !== 'POST') return new Response(null,{status:405})
    switch (new URL(request.url).pathname) {
      case '/admit': return Response.json(this.admit(await request.json(), Date.now()))
      case '/telemetry-budget': {
        const {error} = await request.json() as {error:boolean}
        if (typeof error !== 'boolean') return new Response(null,{status:400})
        return Response.json(this.reserveTelemetry(error,Date.now()))
      }
      case '/select': return Response.json(this.select(await request.json(), Date.now()))
      case '/complete':
        this.complete(await request.json(), Date.now())
        return new Response(null,{status:204})
      default: return new Response(null,{status:404})
    }
  }

  reserveTelemetry(error:boolean,now:number) {
    const day = Math.floor(now/dayMs)
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql
      const previous = sql.exec<{day:number;used:number}>('SELECT day,used FROM telemetry_budget WHERE id=1').toArray()[0]
      if (previous && previous.day > day) return false
      const used = previous?.day === day ? previous.used : 0
      if (used >= (error ? 500 : 400)) return false
      sql.exec('INSERT OR REPLACE INTO telemetry_budget VALUES (1,?,?)',day,used+1)
      return true
    })
  }

  private circuit(id:string): CircuitRow {
    return this.storage.sql.exec<CircuitRow>('SELECT * FROM circuits WHERE id=?',id).toArray()[0]
      ?? {state:'closed',failures:0,generation:0,untilMs:0}
  }

  select({routeId,upstreamIds,policy}: Selection, now:number): Ticket | null {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql
      const cursor = sql.exec<{cursor:number}>('SELECT cursor FROM routing_counters WHERE routeId=?',routeId).toArray()[0]?.cursor ?? 0
      for (let offset=0; offset<upstreamIds.length; offset++) {
        const index = (cursor + offset) % upstreamIds.length
        const upstreamId = upstreamIds[index]!
        const row = this.circuit(upstreamId)
        if (row.state !== 'closed') {
          if (row.untilMs > now) continue
          // Each lease gets a new generation, including a replacement for an expired probe.
          row.generation++
          sql.exec("UPDATE circuits SET state='half-open',generation=?,untilMs=? WHERE id=?",
            row.generation,now+policy.probeTimeoutMs,upstreamId)
        }
        if (upstreamIds.length > 1) sql.exec('INSERT OR REPLACE INTO routing_counters VALUES (?,?)',
          routeId,(index+1)%upstreamIds.length)
        return {upstreamId,generation:row.generation}
      }
      return null
    })
  }

  complete({ticket,failed,policy}: Completion, now:number) {
    this.storage.transactionSync(() => {
      const row = this.circuit(ticket.upstreamId)
      if (row.generation !== ticket.generation || row.state === 'open') return
      if (row.state === 'half-open' && row.untilMs <= now) return
      if (!failed && row.state === 'closed' && row.failures === 0) return
      const failures = failed ? row.failures + 1 : 0
      const open = failed && (row.state === 'half-open' || failures >= policy.threshold)
      const generation = row.generation + Number(open || row.state === 'half-open')
      this.storage.sql.exec('INSERT OR REPLACE INTO circuits VALUES (?,?,?,?,?)',
        ticket.upstreamId,open ? 'open' : 'closed',failures,generation,open ? now+policy.cooldownMs : 0)
    })
  }

  admit(input: Admission, nowMs: number) {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql
      const buckets = [{ identity: 'key/' + input.keyId, policy: input.keyPolicy }]
      if (input.routePolicy) buckets.push({identity:'route/' + input.routeId, policy:input.routePolicy})
      const next = buckets.map(({identity,policy}) => {
        const prior = sql.exec<BucketState>('SELECT balanceUnits,lastRefillMs,policyVersion FROM buckets WHERE identity=?', identity).toArray()[0]
        return {identity, prior, decision:evaluateBucket(prior ?? null, policy, nowMs)}
      })
      const waits = next.filter(row => !row.decision.allowed).map(row => row.decision.retryAfterSeconds)
      const limit = input.routePolicy?.dailyQuota
      let day = Math.floor(nowMs / dayMs)
      let used = 0
      if (limit != null) {
        if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid daily quota')
        const previous = sql.exec<{day:number; used:number}>('SELECT day,used FROM quotas WHERE routeId=?',input.routeId).toArray()[0]
        if (previous && previous.day >= day) {
          day = previous.day
          used = previous.used
        }
        if (used >= limit) waits.push(Math.ceil(((day + 1) * dayMs - nowMs) / 1000))
      }
      const allowed = waits.length === 0
      for (const {identity,prior,decision} of next) {
        const state = decision.state
        // Preserve the refill/version checkpoint on a denial, but refund every provisional charge.
        const balance = state.balanceUnits + (!allowed && decision.allowed ? unitsPerToken : 0)
        if (prior?.balanceUnits === balance && prior.lastRefillMs === state.lastRefillMs &&
            prior.policyVersion === state.policyVersion) continue
        sql.exec('INSERT OR REPLACE INTO buckets VALUES (?,?,?,?)',identity,balance,state.lastRefillMs,state.policyVersion)
      }
      if (allowed && limit != null) sql.exec('INSERT OR REPLACE INTO quotas VALUES (?,?,?)',input.routeId,day,used+1)
      return { allowed, retryAfterSeconds: allowed || waits.includes(null) ? null : Math.max(...waits as number[]) }
    })
  }
}
