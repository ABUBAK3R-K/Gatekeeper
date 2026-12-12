# Gatekeeper

## G0 foundation

The gateway serves a liveness check and one read-only fixture. G0 is partially verified. Worker bundle verification and the deployed smoke test are pending.

```text
GET /health             → gateway → {"status":"ok"}
GET /g/demo/products    → gateway → D1 exact route lookup
                                ↳ enabled DEMO row → service binding → demo Worker GET /products
```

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
| Live D1 and service binding, deployed health and fixture | Pending owner-authorized deployment |

The suite covers liveness without bindings, fixture forwarding, credential and query isolation, migration and seed behavior, invalid bindings, path and method rejection, configuration failure, redirects and origin exceptions. The SQLite adapter runs the same prepared query and migration as the gateway. Runtime binding configuration still needs the deployed smoke test.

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
