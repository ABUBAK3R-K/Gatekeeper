# Gatekeeper — Architecture & Engineering Specification

## 1. Architecture decisions

Control plane (management API) is separate from data plane (gateway). Use a monorepo with shared pure algorithms. D1 is authoritative for configuration and credentials; a SQLite-backed Durable Object coordinates mutable policy state per project. Cache API is ephemeral and location-local. Queues are for optional telemetry, never the authorization path.

```mermaid
flowchart TD
  UI[React dashboard] --> M[Management Worker]
  M --> DB[(D1 configuration and audit)]
  C[API client] --> G[Gateway Worker]
  G --> DB
  G --> DO[Project Durable Object: atomic admission and circuit state]
  G --> CA[Location-local Cache API]
  G --> O[Approved upstream A/B]
  G -. bounded telemetry .-> Q[Analytics Queue]
  Q --> W[Analytics consumer]
  W --> DB
  W -. optional exporter .-> P[Pulse ingestion]
```

Start with a single gateway Worker plus management Worker and a queue consumer; serving dashboard assets from management Worker is acceptable. Separate logical modules even if initially colocated. Use distinct service bindings and environments, not a paid service mesh.

## 2. Request lifecycle

1. Validate method, path, size; create request ID and trace context. Resolve project and route from indexed D1 reads. Reject unrecognized routes or invalid URL encodings; never normalize ambiguous encoded separators into a different route.
2. Parse gateway bearer key, lookup prefix, hash full key with SHA-256 (random high-entropy key, optional server pepper), compare securely, check expiry/revocation, ownership and route scope. Do not cache revocation state in MVP.
3. Atomically evaluate configured token buckets and daily quota in one project Durable Object, before cache. Return 429 with Retry-After; if coordinator unavailable return 503.
4. If cache policy allows, use canonical synthetic cache request with no auth header. Cache key includes project, route, config version, path, exact query and supported representation dimensions. Do not reorder query parameters unless semantics explicitly allow it. Cache hit returns directly after auth/limits.
5. Select upstream using coordinator with circuit admission; if none healthy return 503. For uncached forwarding, use approved base URL, explicit suffix, `redirect: manual`, bounded timeout; reject upstream redirect in MVP (502). Do not forward gateway credentials, cookies or spoofed forwarded headers. Origin-specific auth, if later enabled, is a secret binding and disables caching.
6. Forward request and stream response where appropriate; cache only small explicitly public successful GETs. Remove hop-by-hop headers including Connection-nominated fields; preserve safe end-to-end headers; never expose secret diagnostics. Treat origin errors and timeouts as 502/504 or pass permitted origin status; distinguish gateway vs upstream errors.
7. Report outcome to circuit coordinator with generation/probe ID; stale completion cannot override new state. Bounded telemetry using `ctx.waitUntil`, fail open on export failure; emit sanitized metadata and trace IDs. Client response must not depend on Pulse.

## 3. Core algorithm contracts

### Token bucket

Pure function `(state, policy, nowMs, cost) -> decision, nextState`. State: integer/fixed-point tokens, last refill time, policy version. Refill `min(capacity, tokens + elapsed*rate)` with nonnegative elapsed, deterministic clock injection, persist in SQLite. Use integer units to avoid floating drift. Consume only if every configured bucket and quota passes; compute maximum wait over failed policies; no token consumption on deny. Daily quota uses UTC date and fixed rollover; separate from rolling rate. Policy version changes clamp previous balance rather than grant unlimited refill. No asynchronous fetch inside a storage transaction; no read/await/write race. Single project DO gives simple correctness and a documented hotspot trade-off. Future sharding is out of scope.

### Circuit breaker and routing

State per upstream: state, failures, openedAt, generation, probeId, probeExpiry, lastOutcome. `admit(now)` transitions OPEN to HALF_OPEN after cooldown, grants one lease; competing calls denied. `complete(outcome, generation, probeId)` ignores stale generation/lease; successful probe closes, failed probe reopens. Expired probe can be reclaimed safely. Only network failure, timeout and 5xx count; client 4xx does not open breaker. Use a durable round-robin counter among eligible origins; weighted round robin is optional, with deterministic tests. Keep network requests outside DO transaction. No automatic mutation retry. For MVP, circuit-open origins are skipped, but an already failed request is not retried automatically.

### Cache

Use `caches.default` with explicit cache key and clone only bounded responses. Honor upstream `Cache-Control`, skip private/no-store/no-cache, Set-Cookie, unsupported Vary, upstream credentials or incoming client cookies. Conservative: require `public` or explicit trusted origin contract for shared responses. Clamp TTL to policy/upstream directives. Add `X-Gatekeeper-Cache: HIT|MISS|BYPASS`. Version-based invalidation renders old entries unreachable; cannot promise global purge or hit across regions. No full-body logging or unbounded buffering.

## 4. Data model (D1)

Use TEXT UUIDs or generated IDs, UTC epoch milliseconds, foreign keys, explicit indexes, CHECK constraints. All child rows tenant-scoped through project_id; composite keys where possible. Migrations numbered and checked in. Drizzle is optional; don't hide SQL correctness.

| Table | Key fields / indexes |
|---|---|
| users | id PK, github_id UNIQUE, display_name, created_at |
| sessions | token_hash PK, user_id FK, expires_at INDEX |
| projects | id PK, slug UNIQUE, owner_id FK, status, created_at |
| memberships | (project_id,user_id) PK, role owner/viewer |
| approved_origins | id PK, exact_origin UNIQUE, operator_enabled |
| upstreams | id PK, project_id, approved_origin_id, base_path, weight, enabled |
| routes | id PK, project_id, prefix, method, config_version, enabled; UNIQUE(project_id,prefix,method) |
| route_upstreams | (route_id,upstream_id) PK, project_id, weight |
| api_keys | id PK, project_id, prefix UNIQUE, secret_hash, expires_at, revoked_at, scopes_json |
| rate_policies | route_id PK, capacity, refill_units, daily_quota, version |
| cache_policies | route_id PK, enabled, ttl_s, public_contract |
| circuit_policies | route_id PK, threshold, cooldown_ms, probe_timeout_ms |
| request_events | (project_id,event_id) PK, route_id, ts, status, latency_ms, cache_state, sampled, trace_id; INDEX(project_id,ts) |
| hourly_metrics | (project_id,route_id,hour,sampling_class) PK, count, error_count, sum_ms, histogram_json |
| audit_logs | id PK, project_id, actor_id, action, target_id, ts; INDEX(project_id,ts) |

DO SQLite: `buckets(identity PRIMARY KEY, tokens_units, last_refill_ms, policy_version)`, `quotas(identity, day, used, PRIMARY KEY(identity,day))`, `circuits(upstream_id PRIMARY KEY, state, failures, generation, opened_at, probe_id, probe_expiry)`, `routing_counters(route_id PRIMARY KEY, cursor)`, bounded telemetry budget counter. Remove old quota state on bounded maintenance.

## 5. HTTP contracts

Management JSON endpoints (session cookie and CSRF for mutations):

| Method | Path | Contract |
|---|---|---|
| GET | /auth/github, /auth/callback | OAuth start/callback; state, redirect allowlist |
| POST | /auth/logout | Revoke session |
| GET/POST | /api/projects | List/create authorized projects |
| GET/PATCH | /api/projects/:id | Details/configuration |
| GET/POST | /api/projects/:id/upstreams | List/register approved upstream |
| GET/POST | /api/projects/:id/routes | List/create route |
| PATCH/DELETE | /api/routes/:id | Update/archive route; bump version |
| GET/POST | /api/projects/:id/keys | List metadata/issue secret once |
| DELETE | /api/keys/:id | Revoke |
| PUT | /api/routes/:id/rate-policy | Token bucket config |
| PUT | /api/routes/:id/cache-policy | Cache config |
| PUT | /api/routes/:id/circuit-policy | Breaker config |
| GET | /api/projects/:id/metrics | Bounded time range and granularity |
| GET | /api/projects/:id/logs | Cursor pagination, redacted fields |
| GET | /health | Minimal liveness, no secrets |

Gateway `ANY /g/:projectSlug/*`, bearer key; error JSON `{ "error": {"code":"RATE_LIMITED","message":"...","requestId":"..."} }`. Use 400, 401, 403, 404, 405, 413, 429, 502, 503, 504 as appropriate. Preserve valid upstream status/body for forwarded requests. Management and gateway errors distinguished in telemetry. Include request ID, cache status, Retry-After where applicable. Never expose upstream secret URLs or stack traces in public responses. Document in OpenAPI.

## 6. Telemetry and Pulse integration

Versioned common envelope (coordinate with Pulse):

```json
{
  "schema_version": 1,
  "events": [{
    "id": "unique-event-id",
    "type": "request",
    "service": "gatekeeper-gateway",
    "timestamp_ms": 1800000000000,
    "trace_id": "0123456789abcdef0123456789abcdef",
    "attributes": {"route_id":"products","method":"GET","status":200,"duration_ms":42,"cache_state":"HIT","sample_rate":0.1}
  }]
}
```

Project identity derived from authenticated key; do not trust client tenant fields. Send one compact envelope per accepted sampled request initially; group multiple events within one bounded message when available. `sendBatch` of multiple messages does NOT make them one billed message. Queue consumer at-least-once: deduplicate using event PK and atomically persist aggregate effect (e.g. transaction/batch with an insert trigger on actual insert; or derive aggregates from deduped raw rows). Acknowledge only after commit. Retry transient failures; finite retries then DLQ; malformed messages quarantined without payload secrets. Use bounded message size (target <= 1 KiB for single request record), max 20 events/16 KiB per envelope. For Pulse send authenticated versioned batches from consumer, stable IDs, bounded timeout/retries; integration optional, no shared database. Pulse disabled by default until configured. Do not claim complete telemetry: sampling, quotas and waitUntil failures can drop events.

## 7. Deployment / development

```
gatekeeper/
  apps/{dashboard,management-api,gateway,analytics-consumer}/
  packages/{core,database,shared,telemetry}/
  examples/demo-upstream/
  migrations/ tests/{unit,integration,load}/ docs/ .github/workflows/
  pnpm-workspace.yaml package.json pnpm-lock.yaml
```

Cloudflare Free only. Wrangler config per Worker with D1 binding `DB`, SQLite DO binding `POLICY_STATE` (`new_sqlite_classes` migration), `ANALYTICS_QUEUE`, optional `PULSE` binding or authenticated HTTPS endpoint. Secrets: GitHub OAuth client secret, session signing secret if applicable, optional key pepper, Pulse ingestion key. `.env.example` contains placeholders only; never commit credentials. Use stable compatibility date at implementation; do not invent account IDs. Separate dev/prod bindings and seed data. Deploy D1 migration → demo origin → management/assets → gateway/DO → consumer. CI runs lint/typecheck/test/build; deploy manually or protected workflow with scoped API token. Local emulation may run in Codespaces, not laptop.

Free-tier guardrails: shared account allowance, 100k Worker requests/day and 10 ms HTTP/cron CPU planning limit; D1 and DO have separate read/write/compute caps; queue Free retention 24 h. Queue operations include writes/reads/deletes and size chunks; default normal-operation budget <=500 messages/day for Gatekeeper (roughly 1,500 operations for small successful messages), with an isolated test ceiling of 1,000/day only when shared headroom permits; coordinate with Pulse (400 telemetry messages/day plus 576 health jobs); cap errors too. Count/export budget at project coordinator; cap dashboard queries, raw events and retention. Codespaces 120 core-hours/month on eligible personal Free plan (~60 h 2-core); stop when idle. Never upgrade automatically. Review actual dashboards and quota documentation before enabling public demo.

## 8. Testing and observability

Vitest pure algorithms with injected clock; Workers runtime integration tests for D1/DO/queue; deployed cache tests (local emulation may differ). k6 from GitHub Actions against owned isolated demo, bounded total requests and concurrency; do not exhaust account. Test auth, revocation, path/header forwarding, concurrency, probe race, no cross-tenant cache, queue redelivery, unavailable origin/Pulse. Measure p50/p95/p99 end-to-end and upstream separately; compare same origin and location, report sample size/date and Cloudflare CPU metrics. Explicitly identify sampled analytics. Use structured platform logs with request ID and error codes only.

## 9. References and limitations

Official docs to recheck at implementation (reviewed Dec 2026):
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/queues/platform/pricing/
- https://developers.cloudflare.com/queues/platform/limits/
- https://developers.cloudflare.com/queues/reference/delivery-guarantees/
- https://developers.cloudflare.com/workers/runtime-apis/cache/
- https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/
- https://docs.github.com/en/billing/concepts/product-billing/github-codespaces
- https://www.w3.org/TR/trace-context/

Free-tier CPU, quotas, single-project DO hotspot, cache locality, telemetry loss, and operator-approved origins limit scope. These are deliberate MVP constraints, not production guarantees.
