# Gatekeeper

## G0 foundation

The gateway serves a liveness check and one read-only fixture. G0 passed its foundation exit gate. Both Workers built successfully and the deployed gateway served both expected responses.

```text
GET /health             → gateway → {"status":"ok"}
GET /g/demo/products    → gateway → D1 exact route lookup
                                ↳ enabled DEMO row → service binding → demo Worker GET /products
```

## G1 increment 1 — Project routing

Migration 0002 adds users, owned projects, operator-approved origins, upstreams, routes and route-to-upstream links alongside the G0 fixture. Each link references both endpoints through composite foreign keys containing the project ID. SQLite therefore rejects a link across projects even when both endpoint IDs exist. A separate unique constraint reserves each method and prefix within its project.

The route store looks up an active project by slug and reads its enabled routes for the requested method using bound SQL parameters. The matcher scans these candidates once and retains the longest matching prefix. A prefix matches at the end of the path or before a slash, so `/products/42` selects `/products` and `/products-old` does not. Root is a fallback for the same method. Equal-length matches imply identical prefixes, which the database uniqueness constraint rules out. The scan suits the planned ten-route project limit.

Configured prefixes use unreserved ASCII characters and slash-separated segments. The matcher accepts an isolated, encoded pathname, decodes each segment once and rejects ambiguous separators, dot segments, malformed escapes and nested percent encoding. The HTTP handler for authenticated forwarding will consume the lookup in increment 2. G0 continues to serve its fixed fixture.

Local verification on December 12, 2026 passed strict TypeScript and all 11 Vitest cases (6 foundation, 5 project routing). The upgrade test applied migrations 0001 and 0002 around the existing demo seed in SQLite with foreign keys enabled. Migration 0002 has only been exercised locally.

## G1 increment 2 — Scoped keys and forwarding

The gateway accepts authenticated GET and POST requests at `/g/:slug/*`. The `demo` slug is reserved for the G0 fixture. For other projects the handler matches the route, checks its key, reads the enabled and operator-approved DEMO binding, then calls that service once. The selected route prefix is replaced by the upstream base path. The encoded suffix and query order survive forwarding. Only the bound demo service is supported in this increment.

Migration 0003 stores a public lookup prefix and SHA-256 digest for each key. Each issued secret has 32 random secret bytes in addition to its prefix. The internal issuance function returns the full secret once after D1 commits the key and its route grants in one batch. Composite foreign keys reject cross-project grants. Every request checks the full digest, expiry, revocation and route grant against D1. One extra read buys immediate revocation on the next lookup. The management API for issuing and revoking keys belongs to increment 3.

The gateway counts actual request bytes up to 64 KiB before calling the service, removes hop-by-hop and credential headers, rejects redirects, and applies a three-second origin timeout. Upstream responses stream through; mutations have a single attempt. Run `pnpm typecheck` and `pnpm test` to exercise the real Worker handlers with in-memory SQLite and a counted service binding.

Local verification on December 12, 2026 passed strict TypeScript and all 21 Vitest cases. The 10 new tests cover issuance rollback, GET and POST, credentials and byte limits, revocation, disabled origin approval, redirects, key-store failure, and timeout. Migration 0003 and the authenticated handler have been verified locally only.

## G1 increment 3 — Management Worker

The management Worker has its own entry point and shares the configuration D1 database with the gateway. Register a GitHub OAuth app with the HTTPS management origin as its homepage and exactly `<MANAGEMENT_ORIGIN>/auth/callback` as its callback. Set `MANAGEMENT_ORIGIN` to the origin without a trailing slash, supply `GITHUB_CLIENT_ID`, put `GITHUB_CLIENT_SECRET` in the Worker secret store, and set `ALLOWED_GITHUB_IDS` to comma-separated numeric GitHub user IDs. Apply migrations through 0004. An operator can run `seeds/approved-demo.sql` once to make the bound demo origin selectable. [GitHub OAuth web application flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)

Start login with `GET /auth/github`. A ten-minute host-only cookie binds the initiating browser to the OAuth state and PKCE verifier. The callback checks state, exchanges the code, fetches the GitHub identity and checks the invitation list. The Worker keeps only the digest of an opaque eight-hour session token in D1. Each authenticated request checks expiration and the current invitation list. Logout deletes the session immediately.

`GET /api/session` returns the owner's ID and a session-bound CSRF token. For mutations send the session cookie, the exact management `Origin`, and `X-CSRF-Token`. JSON writes use `Content-Type: application/json`. Management data is same-origin. Each successful configuration change and its audit record commit together.

| Operation | Endpoint and input |
| --- | --- |
| List or create projects | GET or POST `/api/projects`. Create with `{"slug":"shop"}`. |
| Read, rename or archive a project | GET or PATCH `/api/projects/:id`. Archive with `{"status":"archived"}`. |
| Select an approved origin | GET `/api/approved-origins`. Only enabled DEMO bindings are currently usable. |
| List or create upstreams | GET or POST `/api/projects/:id/upstreams`. Supply approvedOriginId, basePath and enabled. PATCH or DELETE `/api/upstreams/:id` edits or disables one. |
| List or create routes | GET or POST `/api/projects/:id/routes`. Supply method (GET or POST), prefix, enabled and one to three upstreamIds. PATCH or DELETE `/api/routes/:id` updates configuration or disables the route and increments its version. |
| List, issue or revoke keys | GET or POST `/api/projects/:id/keys`. Issue with routeIds and optional expiresAt in epoch milliseconds. Only the issuance response contains the secret. DELETE `/api/keys/:id` revokes it. |
| End session | POST `/auth/logout`. |

Projects, upstreams and key lists return up to 50 rows ordered by ID. Pass the last ID as `?after=` for the next page. Route lists fit the ten-route project limit. Disabled routes remain editable. Database constraints enforce the three-active-project account cap, ten stored routes per project and five live keys per project across concurrent inserts. Project owners cannot register external destinations.

On December 12, 2026 the strict TypeScript check and all 27 Vitest cases passed, including six management tests. The tests use real Hono handlers and migration SQL with in-memory SQLite. GitHub token exchange and identity responses are mocked. The management Worker dry build stopped when esbuild could not read a parent directory in the Windows sandbox. The Worker bundle and a live GitHub OAuth callback still need verification in a registry-enabled checkout with normal build permissions.

## G2 first increment — Token bucket

The pure token-bucket decision in `packages/core/src/token-bucket.ts` takes a persisted balance, policy, timestamp and request cost. It caps refill at capacity and subtracts the cost only on acceptance. Integer micro-tokens preserve fractional refill between calls. For example, half a token per second adds 500 micro-tokens per millisecond. Denials report the remaining wait rounded up to whole seconds. With refill disabled, a depleted bucket has no finite retry interval.

The stored timestamp never moves backward. When the policy version advances, the existing balance is clamped to the new capacity and refill at the new rate begins at the evaluation timestamp. On December 12, 2026 strict TypeScript and all 33 Vitest cases passed, including six token-bucket tests covering the pure calculation and serialization. The coordinator below uses that decision inside a storage transaction.

## G2 — Project policy coordinator

Authenticated gateway requests use one SQLite-backed Durable Object per project ID. D1 supplies the verified key ID, its rate policy and any route policy with the authentication lookup. The gateway calls the object before contacting the origin. Each synchronous transaction checks the key bucket, the shared route bucket and the UTC daily route quota. A denial preserves refill progress and charges zero tokens across the participating buckets. A storage error rolls back every write. Storing the current quota day and count in one row per route bounds the number of daily counter rows. The fixed G0 fixture still uses its own read-only path.

A limit returns 429 with an integer Retry-After covering all failed policies. A failed coordinator call returns 503. Only isolated tests use zero refill. A depleted zero-refill bucket advises a recheck after one day, and requires reconfiguration to admit more requests. A single project object serializes decisions for that project, which simplifies atomicity and concentrates load from a busy tenant on one object. [Cloudflare synchronous SQLite transactions](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transactionsync)

Migration 0005 gives existing keys a 20-token burst and refill of one token per second. Owners can PUT capacity (1–1000 tokens) and refillMilliTokensPerSecond (1–100000) to /api/keys/:id/rate-policy. PUT /api/routes/:id/rate-policy also takes dailyQuota (1–100000 or null). Policy writes increment their version and commit with an audit record. Remote rollout requires applying migration 0005 before deploying the new gateway and its SQLite class migration.

**Verification on December 12, 2026.** Strict TypeScript and all 39 Vitest tests passed in the committed checkout. With a 100-token bucket and zero refill, 200 concurrent authenticated gateway calls produced 100 HTTP 200 responses, 100 HTTP 429 responses and 100 origin calls. Separate tests reopened file-backed SQLite after depletion, forced a quota write failure and checked UTC rollover. These runs use the actual gateway and coordinator code with a Node SQLite storage adapter.

The Linux CI workflow also runs pnpm test:policy-runtime. It exercises the native workerd binding, ends the process and opens the same storage directory in a second process. In this Windows sandbox workerd terminated during startup even for an empty control Worker. The native-runtime result is pending; the checks above consumed no cloud quota.

## G3 — Cache and upstream resilience

Authenticated requests pass key and rate checks before cache lookup. The gateway checks that the route version and approved upstreams are still available, then looks in the location-local Cache API for eligible GET requests. A synthetic key hashes the project ID, route ID, version, destination set, exact path and query, and supported representation headers. Each client response gets its own request ID and `Cache-Control: no-store`. The internal cache copy uses a bounded TTL. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

Owners enable caching with `PUT /api/routes/:id/cache-policy`, for example `{"enabled":true,"publicContract":true,"ttlSeconds":30}`. The acknowledgement applies to public data across every origin on the route. TTL is capped at 300 seconds and shortened by upstream freshness directives and response age. Cookies, unkeyed request headers, private responses, Set-Cookie, unsupported Vary and non-200 responses bypass storage. The gateway stops buffering after 64 KiB or one second and preserves the original client stream. Inspect `X-Gatekeeper-Cache` for HIT, MISS or BYPASS. Policy updates increment the route version, making old entries unreachable.

On a miss or bypass the project coordinator uses a durable round-robin cursor to select an eligible upstream. Three consecutive network failures, timeouts or 5xx responses open that upstream's circuit for 30 seconds by default. One caller can obtain a recovery lease after cooldown. Each lease advances the circuit generation, so a late result cannot close a newer circuit. Healthy origins continue serving. The gateway makes one origin attempt per request. Circuit outcomes reflect the fetch through receipt of response headers; failures while streaming a response body are outside that measurement.

Configure a route with `PUT /api/routes/:id/circuit-policy`, for example `{"threshold":3,"cooldownMs":30000,"probeTimeoutMs":5000}`. Circuits are shared per upstream across routes in a project. The triggering request's route policy supplies its failure threshold and timers. Upstream creation and PATCH accept `timeoutMs` from 500 to 5000, defaulting to 3000. Apply D1 migrations through 0007 before a G3 rollout. The object creates its additional SQLite tables when initialized.

**Local verification, December 12, 2026.** Strict TypeScript and all 49 Vitest cases passed in the branch checkout. A repeat cacheable GET produced a hit with one total origin call. A route version change caused a fresh fetch. After three failures, the circuit rejected traffic to the affected origin while a healthy route kept serving. Three competing callers were denied while one recovery request reached the origin, and normal traffic resumed after its success. Cache tests used an in-memory Cache API substitute and circuit tests used SQLite. Deployed same-location cache behavior is unverified.

## G4 first increment — Request analytics

After scoped key authorization the gateway records server-resolved project and route IDs. Each selected event carries its request ID, generated trace ID, method, status, source, cache result and elapsed time through response preparation. Query strings, raw paths, bodies, headers and keys are excluded. Unauthenticated traffic and the G0 fixture produce no tenant events.

Successes are sampled at 10%. Responses with status 400 or higher qualify for priority recording. One named SQLite coordinator reserves at most 500 queue messages per UTC day across all projects in this gateway deployment. Successes can use the first 400 slots; errors can use any remaining slots. A failed send consumes its reservation. Reservation and send run in waitUntil, so a full budget, unavailable queue or abandoned background task can leave gaps in the data while the gateway still serves its response.

Migration 0008 stores raw events under a unique project and event ID. Its AFTER INSERT trigger updates the matching UTC hour and sampling class in the same transaction. A duplicate insert has no effect on either table. The consumer accepts version 1 text envelopes of at most 20 events and 16 KiB, commits each valid envelope before acknowledgement and requests retry on storage failure. Malformed deliveries are discarded with a best-effort rejection counter. The configured queue has three retries and a dead-letter queue. Hourly maintenance removes up to 100 old raw rows and 100 old aggregate rows per run, targeting seven and thirty days respectively. Late replays outside the raw retention window are discarded. [Cloudflare Queue retries and acknowledgements](https://developers.cloudflare.com/queues/configuration/batching-retries/)

| Owner-only endpoint | Response |
| --- | --- |
| GET /api/projects/:id/metrics?hours=24 | Sample counts, errors, total recorded duration, cache hits and rate-limit responses by UTC hour and sampling class. The range is 1–168 hours including the current hour. |
| GET /api/projects/:id/logs?limit=25 | Sanitized events, newest first. The limit is 1–50. Pass nextCursor as after for the following page. |

Both responses identify sampled coverage. Recorded duration includes the upstream wait through response preparation. Queue sends, delivery retries and the remainder of a streamed body fall outside it.

For an authorized rollout, apply migration 0008 to the shared D1 database, configure the consumer's real D1 binding, provision gatekeeper-analytics and gatekeeper-analytics-dlq within the existing Free allowance, then deploy the consumer and gateway. Omitting ANALYTICS_QUEUE disables production of events. The dashboard UI belongs to the next increment.

**Local verification on December 12, 2026.** Strict TypeScript and all 59 Vitest cases passed in the branch checkout. Replaying 50 envelopes of 20 unique events each left exactly 1000 raw rows and an hourly count of 1000. In a separate gateway-to-consumer test two deliveries of the same response produced one hourly error. Queue outage, transient D1 failure, retention, owner isolation and cursor ties were also exercised. Tests use SQLite and in-process queue bindings. The analytics Worker dry build was blocked by esbuild's directory access in the Windows sandbox; live Queue delivery and scheduled cleanup remain unverified.

## Implementation plan and decisions

1. Establish the pnpm workspace, strict TypeScript, two Hono entry points and per-Worker Wrangler configuration. Keep the management plane, dashboard and policy coordinator for their scheduled milestones.
2. Implement the first practical task from goal.md as a fixed fixture. The architecture describes dynamic, tenant-owned routes in G1. G0 uses a dedicated demo_routes table so a fixture never acquires tenant privileges. A later migration can retire this table when the general route model is ready.
3. Apply a schema-only migration and seed separately. The composite primary key supports one indexed lookup by project, method and path. SQL CHECK constraints restrict the binding and route. Replaying the seed preserves an operator's decision to disable the route.
4. Exercise the Worker handlers and real SQL together, typecheck, dry-build both Workers, then smoke-test an owner-authorized Free deployment. CI only verifies source. Neither Worker exposes a public route in the checked-in configuration.

## Request handling

The gateway accepts an exact GET to the fixture and reads its enabled row on each call. Awaiting the D1 decision before calling the origin ensures a failed lookup cannot accidentally forward traffic. A missing or disabled row returns 404. A database failure returns 503. The extra read costs one lookup per fixture request and lets an operator disable it without redeploying.

The code can call only the service bound as DEMO. Constructing a fresh Request gives the fixture a fixed path and strips incoming query values, cookies and credentials by construction. The service binding determines which Worker executes. Redirects and failed origin responses return 502, and an aborted three-second origin fetch returns 504. Only the fixed fixture uses this behavior. General query, body and header forwarding require the G1 contracts. [Cloudflare service binding reference](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/)

Health checks avoid D1 and the demo binding. A 200 on /health establishes that the gateway handles HTTP. The products smoke test additionally checks configuration and origin connectivity.

## Install and verify

Use Node 22.16.0 with Corepack and the pnpm version in package.json. Commands run from the repository root. Tests use in-memory SQLite and in-process Worker calls. They require no local server, Docker, cloud account or secrets.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

CI installs from the checked-in pnpm-lock.yaml. Builds use Wrangler dry runs and write ignored dist directories.

## Verification record

| Check | Result on December 12, 2026 |
| --- | --- |
| Strict TypeScript 5.9.3 | Passed with exit code 0 |
| Shared foundation suite with Node 22.16.0 and Hono 4.13.13 | 6 passed, 0 failed |
| Frozen pnpm install, typecheck and Vitest | Passed in the Windows launcher before the build step. |
| Wrangler dry builds | Passed for gateway and demo upstream. Both generated dist/index.js before the launcher pushed foundation-g0 at c3a946a. Hosted CI status unverified. |
| Live D1 and service binding, deployed health and fixture | Passed. GET /health and GET /g/demo/products each returned HTTP 200 with the expected JSON. Wrangler redeployed the private gateway configuration on 2026-12-12 at 10:14:39 UTC. |

The suite covers liveness without bindings, fixture forwarding, credential and query isolation, migration and seed behavior, invalid bindings, path and method rejection, configuration failure, redirects and origin exceptions. The SQLite adapter runs the same prepared query and migration as the gateway. The deployed products check also exercised the real D1 lookup and the service binding to the demo Worker.

The offline run used cached copies of the pinned compiler and Hono and executed the same cases registered by Vitest. Reproduce these checks after installing dependencies with:

```sh
node node_modules/typescript/bin/tsc --noEmit
node --experimental-strip-types --input-type=module -e "import {test} from 'node:test'; import {foundationTests} from './tests/foundation.mjs'; foundationTests(test)"
```

## Authorized deployment and smoke check

After build verification and owner authorization, use a Free account with available quota. Choose a dedicated foundation D1 database. The deployment uses two Workers, one service binding and D1. The demo origin stays private. Keep credentials in the environment or CI secret store.

1. Run `pnpm exec wrangler d1 create gatekeeper-foundation` once, or select the existing dedicated database. Copy apps/gateway/wrangler.jsonc to apps/gateway/wrangler.deploy.jsonc and set database_id in the DB binding to the actual ID. Use separate config copies and databases for other environments. [Wrangler configuration reference](https://developers.cloudflare.com/workers/wrangler/configuration/)
2. Apply the migration and enable the fixture using the commands below. Review the target account and database before applying remote writes.
3. Deploy the demo Worker and then the gateway. For an explicitly authorized public fixture smoke check, set workers_dev to true only in the gateway deployment copy. This publishes the read-only fixture while enabled. Restore the private configuration and redeploy after the check to bound public exposure.
4. Use the actual gateway URL reported by Wrangler for GATEWAY_URL. Health should return 200 with status ok. Products should return 200 with fixture true and the seeded demonstration product. Record the observed statuses before marking G0 complete.

```sh
pnpm exec wrangler d1 migrations apply DB --remote --config apps/gateway/wrangler.deploy.jsonc
pnpm exec wrangler d1 execute DB --remote --file seeds/demo.sql --config apps/gateway/wrangler.deploy.jsonc
pnpm exec wrangler deploy --config examples/demo-upstream/wrangler.jsonc
pnpm exec wrangler deploy --config apps/gateway/wrangler.deploy.jsonc
curl -i "$GATEWAY_URL/health"
curl -i "$GATEWAY_URL/g/demo/products"
```

## G4 management console

Build the React client with `pnpm --filter @gatekeeper/dashboard build`. The management Worker serves the resulting static assets. Its OAuth callback opens `/app`, where an allowlisted owner can create a project, configure routes, view sampled traffic totals and page through retained request logs.

To connect the demo fixture, open **Upstreams**, select the approved DEMO binding, set the base path to `/products` and register it. Open **Routes**, choose `GET` or `POST`, enter `/items`, select the upstream and save. Open **API keys**, select the route, optionally set a local expiry and issue a key to call `/g/<project-slug>/items`. Archived projects expose read-only configuration.

The destination consists of an operator-approved binding and a validated path. The browser and management API use the same path validator, while the API independently checks ownership and origin approval on each registration. The route form flags duplicate method and prefix combinations from the current list. The database unique constraint handles concurrent submissions.

The UI and API share an origin so the browser can keep the session cookie HTTP-only. The client obtains a CSRF token from the session endpoint, holds it in memory and attaches it to each mutation. The route screen reads the persisted configuration after a successful write. The Worker remains responsible for ownership checks, audit records and advancing the route configuration version.

The overview adds observed counts across hourly buckets and sampling classes. Extrapolating those counts into total traffic would misrepresent errors when the telemetry budget is exhausted. Metrics and logs refresh on demand to bound idle usage.

The issuance dialog shows the full credential once. Copy it before dismissal. The key list displays its public prefix, scopes, creation time, expiry and revocation state. To revoke an active key, confirm its prefix in **API keys**. On the next gateway request the authorization query checks the stored digest, scope, expiry and revocation state. If issuance loses its response, reload the list and revoke any newly created credential whose secret you did not receive.

Apply D1 migration 0009 before deploying the updated management API. It recovers creation dates from historical issuance audit records. Older keys without an issuance record display `Unknown`.

Verification for this increment covered 67 passing tests across 10 files, TypeScript and the Vite production build. The dashboard client integration test received 200 on a scoped route, 403 on an unselected route and 401 after revocation. It also verified that key lists and audit events omit the secret. The migration and interrupted issuance tests passed. Both local Chromium launches closed before opening the test page, so dialog interaction still needs a browser smoke check. Live OAuth and deployed asset routing also remain unverified.

### Route policy editor

Open **Policies**, select a route and choose **Rate limit**, **Cache** or **Circuit breaker**. Each editor loads its current configuration from the management API. Saving writes only the selected policy and reloads the stored values. Discarding edits restores the loaded form values. Archived projects remain readable.

A route without a rate policy initially uses the caller's key limit. Saving a route bucket adds a limit shared by callers of that route. The editor accepts refill rates in requests per second and converts them to integer thousandths for the coordinator. The optional daily quota uses a UTC day. Key-specific rate limits remain configurable through the management API.

Cache invalidation increments the route configuration version in the same D1 batch as its audit record. Because the version is part of the cache key, subsequent requests use a fresh namespace and existing entries expire naturally. Invalidation preserves the TTL and public-data setting. Circuit defaults come from the same constants in the dashboard read API and the gateway. Concurrent saves to the same policy use the last committed settings.

All 70 tests across 10 files passed, along with TypeScript and the Vite production build. Dashboard client integration tests observed a cache miss, a hit and a fresh miss after invalidation. A threshold of one opened the circuit after one origin failure. A one-request daily quota produced HTTP 429 with Retry-After. Tests also covered denied cross-owner access and read-only archived routes. Browser interaction and live deployment of this increment remain unverified.

### Request playground

Open **Playground** in an active project, select an enabled GET or POST route and enter a scoped key. Each click sends one request through the private gateway service binding. Leaving the key blank exercises gateway authentication. POST uses the fixed fixture body `{"fixture":true}`. The result shows the gateway status, request ID, available cache and retry headers, the response preview and elapsed time measured by the management Worker.

To observe caching, use a GET route mapped to the demo service's `/products` endpoint with shared caching enabled and the public-data contract acknowledged. Send twice to observe the reported cache state. To exercise failure handling, register a separate demo upstream with base path `/unavailable`, map a GET route to it and issue a key scoped to that route. The fixture returns 503 and participates in the normal circuit-breaker policy.

The browser submits a route ID. The management Worker verifies the owner and derives the destination path and method from stored configuration. It forwards the supplied bearer key through the private binding. The gateway checks scope and strips the credential before calling the demo origin. Only selected response headers and the first 8 KiB of body reach the dashboard.

Each active project can run 100 playground requests per UTC day. A single conditional D1 upsert reserves each run before dispatch, including failed calls. The counter reuses one row per project at rollover. This limit applies to the playground; gateway key and route policies still apply to the forwarded request.

Before deployment, apply D1 migration 0010 and point the management Worker's `GATEWAY` service binding at the gateway Worker in the same environment. The fixture and gateway can remain private.

All 73 tests across 10 files passed, TypeScript passed and Vite built the production dashboard. The integration tests traversed the dashboard client, management API, gateway and demo Worker. They covered scoped GET/POST, a cache hit, rate limiting, simulated failure, rejected tenant access, concurrent use of the last daily slot, rollover and bounded previews. Browser interaction and live service binding resolution remain unverified.

## G5 release preparation — HTTP methods

Authenticated project routes support GET, HEAD, POST, PUT, PATCH and DELETE. Create a separate route for each method in the dashboard or management API and grant the key access to each required route. HEAD never inherits GET permissions and returns no body. Only GET can use the shared cache. The bound demo service acknowledges writes to /products without changing the fixture. The public fixture remains GET-only and the playground accepts GET and POST.

Migration 0002 already permits all six methods. Update the analytics consumer before enabling new methods so it accepts their events. No additional migration is required for this change.

Local verification on December 19, 2026 passed strict TypeScript, 78 tests across 10 files, the dashboard production build and four Worker dry runs. The test command searches only tests/ to exclude duplicate suites in Wrangler scratch directories. Integration tests cover independent grants, forwarding, cache bypass and telemetry decoding for each added method. Live deployment and browser interaction remain unverified.

## G5 security review — Route edits and public caching

Apply migration 0011_route_permissions.sql before rolling out the updated management Worker. SQLite triggers enforce the following rules inside the same transaction as the edit and audit record.

- Changing a route's method returns HTTP 409 while any unrevoked key has a grant, including expired keys. Create a separate route to keep existing keys working. Revoking a key also removes access to its other routes.
- Changing a prefix, replacing the upstream list (even with the same list), or changing a linked upstream's base path or approved origin turns off shared caching and clears the public-data acknowledgment. The saved TTL remains. Review all linked destinations before approving caching again. Existing keys still follow the route ID across same-method edits.
- Public cache approval on a non-GET route returns HTTP 400. Migration 0011 clears previous non-GET approvals. Review existing GET approvals before release because earlier edits cannot be reconstructed from the current configuration.

Local checks on December 19, 2026 passed all 80 tests in 10 files, strict TypeScript, the dashboard build and four Worker dry runs. The review covered ownership checks, key scope and revocation, forwarding to the approved demo binding and cache isolation. Tests use SQLite and in-process services. Live D1 migration, GitHub OAuth, deployed edge cache and browser behavior still require verification.
