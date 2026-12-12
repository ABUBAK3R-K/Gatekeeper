# Gatekeeper — Product Requirements Document

**Version:** 1.0 | **Status:** Proposed build specification | **Target:** portfolio-grade MVP, zero paid infrastructure

Gatekeeper (also referred to as Gateway) is a serverless API gateway and management platform. It is independent of Pulse, with an optional telemetry integration. Build a real, configurable request-processing system, not a UI mock or a wrapper around a managed API gateway.

## 1. Problem and audience

Small teams and solo developers need consistent authentication, traffic limits, caching, routing and failure handling across APIs. Gatekeeper centralizes these responsibilities. Primary users are developers who own the upstream APIs; secondary users are their API clients and interviewers exploring a safe demonstration.

**User story:** Sign in → create a project → register an approved upstream → create a route → issue a scoped key → call the gateway → observe traffic, test policies and investigate failures.

## 2. Constraints and product decisions

- Zero-cost target: Cloudflare Workers Free, D1, SQLite-backed Durable Objects, Queues, static assets; free `workers.dev` hostnames; GitHub Actions and Codespaces within quotas. No VPS, custom domain, payment card, paid plans, Docker, Redis, Kafka or Kubernetes required.
- Use TypeScript (strict), Hono, React + Vite, Tailwind, shadcn/ui, Zod, Drizzle or parameterized D1 SQL, pnpm, Wrangler and Vitest. Prefer Web Platform APIs. Pin versions and lockfile at implementation.
- Owner-only / invited testers. Only operator-approved HTTPS origins or explicitly bound demo services. Public read-only dashboard or bounded fixed demo; no open proxy or anonymous upstream registration.
- Deliver MVP in roughly five development weeks after shared foundation; schedule is a planning estimate. Backend correctness before visual polish.

## 3. Functional requirements

| ID | Priority | Requirement / acceptance condition |
|---|---|---|
| GK-01 | P0 | GitHub OAuth dashboard login, session expiration/logout, project ownership; unauthenticated admin requests return 401, unrelated users cannot read or mutate projects. |
| GK-02 | P0 | Create/list/edit/archive projects, approved upstreams and routes; reject duplicate route/method combinations; validate policy schemas. |
| GK-03 | P0 | Generate random scoped keys, reveal secret once, persist hash and lookup prefix, support expiry/revoke; rejected keys never reach origin. |
| GK-04 | P0 | Proxy GET/HEAD/POST/PUT/PATCH/DELETE to approved upstreams; longest segment-prefix and method match; preserve query, body and valid headers; strip hop-by-hop and gateway credentials; bounded timeout and consistent errors. |
| GK-05 | P0 | Atomic per-key token bucket via SQLite Durable Object; optional per-route policy in same project object; return 429 and Retry-After on rejection. |
| GK-06 | P0 | Explicitly enabled public GET response cache with TTL, tenant/route/version-scoped keys and no private-response leakage. Show hit/miss/bypass. |
| GK-07 | P0 | Circuit breaker per upstream (closed/open/half-open); bounded probe, cooldown, recovery; return 503 when unavailable. |
| GK-08 | P1 | Round robin among healthy origins; P2 weighted round robin; do not retry mutations automatically. |
| GK-09 | P0 | Compact asynchronous request events and aggregated dashboard counts; sampled success and capped error events; queue failures never fail client requests. |
| GK-10 | P0 | Dashboard routes, keys, policies, upstreams, metrics and read-only request history; real API integration; loading/error/empty states. |
| GK-11 | P1 | Fixed demo playground with request/response display, key test, 429, cache hit and simulated upstream failure. |
| GK-12 | P1 | Optional Pulse exporter using authenticated batch endpoint; gateway continues during Pulse failure. |
| GK-13 | P0 | Audit configuration changes; protect secrets; bounded retention, pagination and quotas; document security limitations. |

P0 = required for resume-ready MVP; P1 = after stable MVP; P2 = optional. No arbitrary user code, service mesh, full WAF, custom domains, billing, global strongly consistent cache or production SLA.

## 4. Product rules and defaults

- Gateway path `/g/:projectSlug/*`; route prefix matching must respect path segment boundaries. Project slugs unique; method exact match first; deterministic tie-break. Upstream base path + suffix built using URL parsing, never arbitrary destination input.
- Default per-key bucket capacity 20, refill 1 token/sec, configurable within safe caps. Rate limits apply before cache hits. Project-wide limit optional; apply all configured buckets in one atomic decision or none. 429 includes integer Retry-After in seconds.
- Default upstream timeout 3 seconds (bounded 0.5–5 s); no automatic write retries. Circuit opens after 3 consecutive eligible failures; cooldown 30 seconds; single recovery probe with expiring lease. 4xx generally not origin failure; network/timeout/5xx count. Late responses must not incorrectly close a newer circuit generation.
- Cache opt-in per route, GET only, default TTL 30 s, max 300 s. No Set-Cookie, private/no-store, unsupported Vary, personalized data, or non-200 responses. Never use gateway token as cache key or forward it upstream. If upstream auth/cookies are required, bypass cache entirely. Treat route policy version as part of cache key.
- Cap request body at 64 KiB for MVP, cacheable response 64 KiB; reject oversized input (413); bound response buffering/logging. Default max 3 demo projects, 10 routes/project, 3 origins/route, 5 keys/project. Adjustable downward for free quotas.
- Success telemetry sampled 10% or lower; errors prioritized within hard daily event budget. Exact request counts only if counted independently; sampled analytics clearly marked. Raw events 7 days, aggregate 30 days; bounded cleanup.

## 5. Non-functional requirements

- Security: tenant scoping in every lookup; secure HttpOnly session cookies, CSRF protection, OAuth state and PKCE if supported, least privilege, secret bindings, parameterized SQL, strict CORS, no secrets/body/query values in logs. Separate dashboard and gateway origins where practical.
- Origin safety: approved fixed HTTPS hosts, no IP literals/private or metadata destinations, no credentials in URLs, no arbitrary redirect following, no user-controlled Host/forwarded headers; do not claim generic SSRF protection for arbitrary public DNS names.
- Availability: fail closed when auth/config/rate enforcement cannot be evaluated (503); cache errors bypass; telemetry errors fail open. Explicit user-visible status for dependency failures.
- Performance: target p95 overhead <50 ms for a controlled demo, not a guarantee; measure wall latency and CPU separately. HTTP/cron CPU budget is tight; benchmark on deployed Workers and simplify hot path if needed.
- Usability: keyboard-accessible responsive UI, clear HTTP response explanations, no fake metrics presented as live data.

## 6. Acceptance tests

| Test | Expected outcome |
|---|---|
| 200 concurrent requests with 100 tokens and refill disabled in isolated test | Exactly 100 admitted, 100 rejected; origin counter matches admitted requests. |
| Restart/evict rate state | Persisted bucket does not reset to full. |
| Key revoked | Next authorized lookup rejects it; no stale key cache in MVP. |
| Two overlapping route prefixes | Correct deterministic segment-based match. |
| Unauthorized tenant access | 403 or opaque 404, no leaked metadata. |
| Public cacheable GET repeated in same location | Second request hits cache and origin count does not increase. |
| Private response / changed policy version | No unsafe cache hit. |
| Three forced upstream failures | Circuit opens; subsequent call does not reach origin; one recovery probe after cooldown. |
| Pulse or queue unavailable | Valid gateway request still returns origin response. |
| Duplicate telemetry message | No duplicate raw event or aggregate increment. |
| Unapproved URL or redirect | Rejected; no outbound request to redirected host. |

## 7. Deliverables and non-goals

A working deployed gateway, management UI, two owned demo upstreams, documented OpenAPI contract, migrations, automated tests, reproducible CI benchmarks, README, architecture decisions, demo video and honest resume bullets. No production security or availability claims. See `architecture.md` for engineering contracts, `design.md` for interface specs, `goal.md` for build order and definition of done.
