# Gatekeeper — UI/UX and Interaction Design

## 1. Design direction

Minimal developer infrastructure console, inspired by the density and clarity of modern cloud dashboards without copying any product. Dark by default with light mode optional; no gradients, glassmorphism, decorative illustrations or excessive animation. Real metrics only; explicitly label seeded demo data. Desktop-first but usable on mobile. Use React/Vite, Tailwind, shadcn/ui, Lucide icons, a lightweight chart library and semantic HTML.

### Design tokens

| Token | Dark value | Purpose |
|---|---|---|
| background | #101114 | Application canvas |
| surface | #181A20 | Panels and sidebar |
| raised | #22252D | Inputs / hover |
| border | #343741 | Subtle separation |
| primary | #818CF8 | Selected controls, primary actions |
| foreground | #F1F3F7 | Main text |
| muted | #A1A7B3 | Secondary text |
| success | #4ADE80 | Healthy / permitted |
| warning | #FBBF24 | Degraded / limited |
| danger | #F87171 | Failed / revoked |

Typography: system sans or Inter, monospace for URLs, methods, IDs and payloads. Base 14px, page title 24–28px, KPI value 24–32px. 4/8px spacing grid; card radius 8px; one-pixel borders; use text labels as well as color. Meet WCAG AA contrast; visible focus ring; keyboard navigation and accessible form errors.

## 2. Layout and navigation

Desktop: 220–240px sidebar, 56px header, content max width 1440px, 24px gutters. Sidebar groups Workspace (Overview, Projects), Gateway (Routes, Upstreams, API Keys, Policies), Observe (Request Logs), Developer (Playground, Docs), Settings. Header project switcher, environment/demo indicator, user menu. Mobile: collapse sidebar to drawer, stack cards, scroll tables horizontally; do not hide critical actions.

Routes: `/`, `/login`, `/app`, `/app/projects`, `/app/:project/overview`, `/routes`, `/upstreams`, `/keys`, `/policies`, `/logs`, `/playground`, `/settings`, `/docs` (project subpaths under `/app/:project`). Auth guard, project guard, read-only demo guard.

## 3. Screen specifications

| Screen | Content / interactions |
|---|---|
| Landing | Short value proposition, architecture illustration using simple HTML/CSS, GitHub/demo/docs links. No fake customer counts. |
| Login | GitHub sign in, access restriction notice; handle expired/denied OAuth. |
| Overview | Request sample count, error rate, p95 overhead if measured, cache hit rate, 429 count, time range, route table, traffic/error charts. Show sample coverage and freshness. |
| Projects | Project list, slug, route count, status; create/archive confirmation. |
| Routes | Filter method/status; table prefix, upstream, auth, cache, updated; create/edit form with path preview, method and enabled state. |
| Upstreams | Approved origin selector, path, weight, timeout, circuit state and latest observed outcome. No arbitrary URL entry in public demo. |
| Keys | Masked prefix, scopes, last created, expiry/revoked state; issue modal reveals secret once with copy and warning; revoke confirmation. |
| Policies | Tabs for rate, cache and circuit; sliders or validated numeric inputs, units, save/reset; preview effective route policies. |
| Logs | Time/method/status/route/cache filters; cursor pagination; detail drawer with request ID, trace ID, duration and sanitized metadata. No raw credentials or body. |
| Playground | Fixed owned upstream routes; method/path, safe body for predefined test case, redacted auth control; send, display response code, headers, JSON, latency and cache state. |
| Settings | Workspace metadata, retention/limits, Pulse integration status (secret input write-only), audit history and documentation. |

### Overview wireframe

```text
┌───────────────┬───────────────────────────────────────────┐
│ Gatekeeper    │ Project: Demo Shop ▾      Demo • Account │
│ Overview      ├───────────────────────────────────────────┤
│ Routes        │ Gateway overview        Range: Last 24h ▾ │
│ Upstreams     │ [Requests] [Error rate] [P95] [Cache hit]  │
│ API Keys      │ ┌────────── Traffic / errors ──────────┐  │
│ Policies      │ └─────────────────────────────────────┘  │
│ Request logs  │ Routes                Status     Latency │
│ Playground    │ GET /products         Healthy    40 ms   │
│ Docs          │ POST /orders          Degraded   420 ms  │
│ Settings      │ Sampled telemetry • Updated 2 min ago    │
└───────────────┴───────────────────────────────────────────┘
```

## 4. Interaction details

- Route creation: project → method → prefix → approved upstream(s) → policy defaults → review → save. Inline validation for duplicates and invalid paths; don't optimistically show success before persistence. Show generated gateway URL and copyable curl example with a placeholder token.
- Rate policy: capacity, refill per second, optional daily quota, concise example explaining burst vs steady rate. Display 429 + Retry-After in playground when exceeded.
- Cache settings: explicit public-data acknowledgment; TTL; bypass warning if upstream credentials/cookies used; HIT/MISS/BYPASS labels. Invalidation action bumps version; explain old cache entries expire naturally.
- Circuit UI: state chip with text, failure count, cooldown remaining if available; simulation controls only on operator-owned demo; no fake production manipulation. Disable submit while pending.
- Key display: never persist full key in browser storage, logs or query strings. Mask key in example unless user explicitly copies issued value. Revocation requires confirmation; show success only after backend response.
- Errors: clear messages for 401/403/404/429/503/504; retry safe dashboard GETs only. Empty state offers relevant next action; skeleton while loading; stale-data banner on analytics errors. All timestamps in local display with UTC tooltip.

## 5. Data fetching and accessibility

Use typed API client and schema validation; query cache with explicit invalidation after mutations, no optimistic security policy updates. Poll overview every 30–60 s while visible; no expensive live WebSocket for MVP. Paginated tables, debounce filter queries. Charts aggregate from backend; never fabricate time series to fill empty states. Accessible table captions, form labels, focus management for dialogs and toast announcements. Avoid auto-refresh when tab hidden.

## 6. Public demo and visual acceptance

Public viewer may inspect seeded metadata or live read-only bounded data; safe fixed playground only, no arbitrary origins or key issuance. Clearly distinguish live vs fixture. Verify mobile widths 360/768/1440, keyboard-only navigation, contrast, no overflow, empty/error/loading states. Interview flow: show route → request → rate limit → cache → circuit failure → trace link to Pulse. Visual polish follows backend completion; screenshot only real feature states for portfolio.
