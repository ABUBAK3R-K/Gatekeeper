# Gatekeeper — Goals, Milestones and Coding-Agent Instructions

## 1. Final goal

Ship a working, independent API gateway that demonstrates backend engineering: dynamic HTTP routing, scoped credentials, atomic distributed rate limiting, safe caching, fault-tolerant upstream routing and asynchronous traffic analytics. It must run entirely on free cloud services, be reproducible from source, and be explainable by a final-year engineering student. Pulse is optional integration, not a runtime prerequisite.

Success is measured by correct behavior and test evidence, not number of frameworks or visual features. Target 6 weeks including one shared foundation week, 10–12 hours/week. If schedule slips, defer weighted routing, extra dashboard screens and full public onboarding; never defer security/correctness.

## 2. Agent operating instructions

Read all four Markdown files before coding. `PRD.md` defines scope; `architecture.md` defines technical invariants; `design.md` defines UI; this file defines milestones. If conflict, choose the more restrictive security and cost requirement and document the decision. Do not implement the entire product in one pass. Start with milestone G0, propose a small task plan, implement only that milestone, run tests, update README and commit or report changes. Do not silently change frameworks, paid services, tenancy model or feature scope. Never fabricate deployment URLs, benchmark results or test passes. Ask owner for Cloudflare/GitHub secrets only when needed; use secret store, not committed files. No account upgrades or external deployment without owner authorization.

Prefer code that is readable by a student. Explain each core algorithm, why it is correct, and trade-offs. Pure functions should be independently tested; keep vendor-specific code in adapters. Generate no unnecessary microservices. No Docker or server running on laptop; use Codespaces, remote Wrangler or CI. Pin dependencies and produce `.env.example` placeholders.

## 3. Milestones and acceptance gates

| Milestone | Target | Tasks | Exit gate |
|---|---|---|---|
| G0 — Foundation | Week 1 | pnpm workspace, strict TypeScript, Hono, Wrangler, GitHub Actions, D1 migration, simple demo Worker; learn fetch, SQL, async/await | Deployed `/health` and approved origin; reproducible typecheck/test/build. |
| G1 — Core gateway | Week 2 | D1 project/route lookup, fixed demo origin, URL/header validation, scoped key auth, admin auth and configuration APIs | Dynamic proxy forwards GET/POST correctly, rejects unapproved origin and unauthorized requests; tenant tests pass. |
| G2 — Policy coordinator | Week 3 | SQLite DO, token bucket, quota, atomic admission, injected clock, restart/race tests | 200 concurrent test requests with 100 tokens/no refill admit exactly 100; documented persistence. |
| G3 — Cache & resilience | Week 4 | Cache policy and versioning, bounded timeout, circuit state machine, probe generation; round robin if time | Repeated GET reduces origin calls; private data never cached; forced failures open circuit; single recovery probe; healthy service unaffected. |
| G4 — Analytics & dashboard | Week 5 | Queue consumer with atomic dedup, sampling/budget, UI routes/keys/policies/logs/playground, audit events | Real dashboard config changes gateway behavior; duplicate event doesn't change counts; telemetry outage leaves proxy working. |
| G5 — Release | Week 6 | Security audit, controlled k6, docs, free deployment, demo recording, Pulse exporter contract | All P0 acceptance tests pass, measured results recorded, demo is safe, public access restricted, spend remains zero. |

First practical task: implement a tiny Worker with `/health` and `/g/demo/products` forwarding to an owned demo Worker (service binding or fixed HTTPS origin), then load approved route from D1. No dashboard until this works. Early smoke test via curl and Vitest. Temporary fixed key/seed config permitted only in dev; replace before public release.

## 4. Verification and release checklist

- [ ] Fresh clone can install, typecheck, build and test using documented commands.
- [ ] All migrations versioned; seed data separate from live secrets.
- [ ] Core routing, token bucket, circuit breaker, cache and idempotent consumer tests pass.
- [ ] Security cases: unauthorized tenant, expired/revoked key, invalid destination, redirect, unsafe cache, oversized body.
- [ ] Live controlled benchmark with sample count, environment, CPU and latency distributions; no invented numbers.
- [ ] Free usage dashboard checked, daily caps and retention enabled, Codespaces stopped when idle.
- [ ] README contains setup, architecture diagram, API examples, limitations and deployment instructions.
- [ ] OpenAPI spec, ADRs (D1 vs external DB, DO coordination, cache locality, sampling), `docs/benchmarks.md`, safe public demo.
- [ ] Four-minute recorded demo and resume bullets reflect actual implementation.

## 5. Benchmark plan

Controlled tests only against owned demo: 200 concurrent admission attempts (100 tokens, no refill), 50–200 cacheable calls in same region, circuit failure/recovery scenario, 1,000 bounded synthetic telemetry events if quota allows (prefer local runtime for bulk). Test exact admission, origin hit counter, zero duplicate aggregate effects, probe lease correctness. Measure p50/p95/p99 and upstream vs gateway time; target p95 overhead <50 ms and CPU within free HTTP limit, but record actual results and optimize if unmet. Do not infer global scalability or uptime from a short test.

## 6. Resume and interview deliverables

Potential entry after implementation:

**Gatekeeper — Distributed API Gateway** | TypeScript, Hono, Workers, Durable Objects, D1, Queues
- Engineered a serverless reverse proxy with scoped API keys, atomic token-bucket rate limiting and tenant-isolated response caching.
- Implemented circuit-breaker recovery and upstream routing, verified through concurrency and failure-injection tests.
- Designed asynchronous sampled traffic analytics and documented performance trade-offs under free-tier constraints.

Replace generic bullets with actual measured data if available. Explain how requests share state, why rate limiting precedes cache, why a cache is location-local, why queue retries need idempotency, how to secure an origin and where design stops scaling. Link GitHub, public demo and docs only after verified.

## 7. Definition of done

P0 features complete, tests passing with evidence, no known critical authorization/cache/SSRF flaw within stated threat model, no paid dependencies, reproducible deployment, public demo restricted, actual benchmarks and documented limits. If something remains incomplete, mark it explicitly instead of claiming it on resume. Start Pulse after G3/G4 stable; finish Gatekeeper release before integration.
