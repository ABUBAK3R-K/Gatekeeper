import type { Route } from './match-route.ts'
import type { Admission } from './policy-state.ts'

export interface Statement {
  bind(...values: (string | number | null)[]): Statement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}

export interface Database {
  prepare(sql: string): Statement
  batch(queries: Statement[]): Promise<unknown>
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function digest(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
}

// Called by trusted code after management authorization. D1 batch is atomic.
export async function issueKey(db: Database, projectId: string, routeIds: readonly string[], expiresAt: number | null = null,
  audit?: (id: string) => Statement) {
  const scopes = [...new Set(routeIds)]
  if (!scopes.length || scopes.length > 10) throw new RangeError('Expected one to ten route scopes.')
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) {
    throw new RangeError('Expiry must be a future epoch timestamp in milliseconds.')
  }
  const id = crypto.randomUUID()
  const prefix = hex(crypto.getRandomValues(new Uint8Array(12)))
  const secret = 'gk_' + prefix + '_' + hex(crypto.getRandomValues(new Uint8Array(32)))
  const key = db.prepare('INSERT INTO api_keys (id,project_id,prefix,secret_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)')
    .bind(id, projectId, prefix, await digest(secret), expiresAt, Date.now())
  const scope = db.prepare('INSERT INTO api_key_routes (project_id,key_id,route_id) VALUES (?,?,?)')
  const writes = [key, ...scopes.map(routeId => scope.bind(projectId, id, routeId))]
  if (audit) writes.push(audit(id))
  await db.batch(writes)
  return { id, prefix, secret }
}

export async function revokeKey(db: Database, projectId: string, id: string, audit?: Statement) {
  const update = db.prepare('UPDATE api_keys SET revoked_at = ? WHERE project_id = ? AND id = ? AND revoked_at IS NULL')
    .bind(Date.now(), projectId, id)
  if (audit) await db.batch([update, audit])
  else await update.run()
}

export async function authorizeKey(db: Database, authorization: string | null, route: Route): Promise<401 | 403 | Admission> {
  const match = /^Bearer (gk_([0-9a-f]{24})_[0-9a-f]{64})$/i.exec(authorization ?? '')
  if (!match) return 401
  const key = await db.prepare(`
    SELECT k.id,k.secret_hash,k.expires_at,k.revoked_at,k.capacity,k.refill_units,k.policy_version,
      p.capacity AS routeCapacity,p.refill_units AS routeRefill,p.version AS routeVersion,p.daily_quota,
      EXISTS (SELECT 1 FROM api_key_routes s WHERE s.project_id = k.project_id
        AND s.key_id = k.id AND s.route_id = ?) AS scoped
    FROM api_keys k LEFT JOIN rate_policies p ON p.project_id=k.project_id AND p.route_id=?
    WHERE k.project_id = ? AND k.prefix = ?
  `).bind(route.id, route.id, route.projectId, match[2]!).first<{
    secret_hash: string; expires_at: number | null; revoked_at: number | null; scoped: number
    id:string; capacity:number; refill_units:number; policy_version:number;
    routeCapacity:number | null; routeRefill:number | null; routeVersion:number | null; daily_quota:number | null
  }>()
  if (!key || key.revoked_at !== null || (key.expires_at !== null && key.expires_at <= Date.now())) return 401
  const hash = await digest(match[1]!)
  let difference = 0
  for (let i = 0; i < hash.length; i++) difference |= hash.charCodeAt(i) ^ key.secret_hash.charCodeAt(i)
  if (difference !== 0) return 401
  if (!key.scoped) return 403
  return {
    keyId:key.id, keyPolicy:{capacity:key.capacity,refillMilliTokensPerSecond:key.refill_units,version:key.policy_version},
    routeId:route.id, routePolicy:key.routeVersion === null ? null : {
      capacity:key.routeCapacity!,refillMilliTokensPerSecond:key.routeRefill!,version:key.routeVersion,dailyQuota:key.daily_quota,
    },
  }
}
