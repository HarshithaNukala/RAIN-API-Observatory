# RAIN API Observatory — Viva Reference Guide

Quick-reference guide covering the core Viva concepts and the 10 full-stack engineering concepts integrated into RAIN API Observatory. For the earlier 17-concept mapping, see [kalvium-concept-mapping.md](kalvium-concept-mapping.md).

---

## Core Foundation Concepts

1. **LLM API Integration:** Backend-only Google Gemini adapter ([`gemini-client.ts`](../apps/server/src/ai/gemini-client.ts), `IncidentLlmProvider`) behind JWT auth & per-user rate limiters, with PII/header redaction ([`prompt-builder.ts`](../apps/server/src/ai/prompt-builder.ts)) and Zod structured output validation (`AiStructuredAnalysisSchema`).
2. **JavaScript — Hoisting:** Isolated interactive page at `/learn/javascript-hoisting` ([`hoisting-demos.ts`](../apps/web/src/examples/hoisting/hoisting-demos.ts), [`hoisting-lesson-page.tsx`](../apps/web/src/examples/hoisting/hoisting-lesson-page.tsx)) and backend examples ([`js-fundamentals.ts`](../apps/server/src/examples/js-fundamentals.ts)) contrasting function declarations, `var` (`undefined`), `let`/`const` Temporal Dead Zone (`ReferenceError`), and `var` function expressions (`TypeError`).
3. **Relational Schema Modeling (PostgreSQL & Drizzle ORM):** Complete normalized PostgreSQL schema with typed `relations(...)` across 15 tables, cascading FKs, partial unique indexes, CHECK constraints, RLS, and migrations `0000`–`0008` ([`schema.ts`](../apps/server/src/db/schema.ts), [`schema.test.ts`](../apps/server/src/db/schema.test.ts)).

---

## Extended Engineering Concepts (10 Production Integrations)

### 1. Embedding vs Referencing Relationships — MongoDB / NoSQL

- **Files:** [`apps/server/src/ai/ai-analysis-model.ts`](../apps/server/src/ai/ai-analysis-model.ts), [`apps/server/src/ai/ai-analytics-pipeline.ts`](../apps/server/src/ai/ai-analytics-pipeline.ts), [`tests/integration/ai-mongodb.test.ts`](../tests/integration/ai-mongodb.test.ts)
- **How it works:**
  - **Embedded documents:** `IncidentAiAnalysis` embeds bounded subdocuments (`analysis`, `contextSnapshot`, `embeddedTimeline` with `_id: false`) inside a single parent document for single-query atomic reads/writes and point-in-time historical snapshots.
  - **Referenced documents:** `IncidentPostmortem` stores a normalized `monitorRef: ObjectId` referencing `MonitorCatalog` (`ref: 'MonitorCatalog'`) resolved via Mongoose `.populate()` / `$lookup`. Updating shared metadata in `MonitorCatalog` reflects on subsequent populated reads without rewriting every historical document or risking the 16 MB BSON limit.
- **Demonstrate / Test:** `tests/integration/ai-mongodb.test.ts` (runs in CI with `mongo:7.0` / Docker).
- **Viva summary:** _"Embed bounded, immutable point-in-time data like AI snapshot summaries for single-query reads; reference shared or growing entities via identifiers (`ObjectId`) when consistency and avoiding data duplication matter."_

### 2. Aggregation Pipelines — MongoDB

- **Files:** [`apps/server/src/ai/ai-analytics-pipeline.ts`](../apps/server/src/ai/ai-analytics-pipeline.ts), [`apps/server/src/ai/ai-analytics-pipeline.test.ts`](../apps/server/src/ai/ai-analytics-pipeline.test.ts), [`tests/integration/ai-mongodb.test.ts`](../tests/integration/ai-mongodb.test.ts)
- **How it works:** `buildCheckHealthAggregationPipeline` constructs a server-side MongoDB aggregation pipeline with:
  1. `$match` — tenant-scoped (`ownerId`) + time-window (`checkedAt >= since`)
  2. `$group` — computes `totalChecks`, `successfulChecks` (`SUCCESS`/`DEGRADED`), `failedChecks` (`FAILURE`), and `avgResponseTimeMs` (`$avg`) per `monitorId`
  3. `$project` — computes rounded `avgResponseTimeMs` and `failureRate` (`failedChecks / totalChecks`)
  4. `$sort` — orders by `failureRate DESC`, `totalChecks DESC`, `monitorId ASC`
- **Demonstrate / Test:** Unit test `npx vitest run apps/server/src/ai/ai-analytics-pipeline.test.ts`; full DB execution in `tests/integration/ai-mongodb.test.ts`.
- **Viva summary:** _"MongoDB executes `$match`, `$group`, `$project`, and `$sort` inside the database engine to compute per-monitor totals, failure rates, and average latency without pulling raw telemetry into Node memory."_

### 3. Input Sanitization & Injection Awareness

- **Files:** [`packages/shared/src/input-sanitization.ts`](../packages/shared/src/input-sanitization.ts), [`packages/shared/src/input-sanitization.test.ts`](../packages/shared/src/input-sanitization.test.ts), [`apps/server/src/http/input-security.ts`](../apps/server/src/http/input-security.ts), [`apps/server/src/http/input-security.test.ts`](../apps/server/src/http/input-security.test.ts), [`apps/web/src/auth/schemas.ts`](../apps/web/src/auth/schemas.ts), [`apps/web/src/auth/schemas.test.ts`](../apps/web/src/auth/schemas.test.ts)
- **How it works:**
  - Server middleware (`inputSecurityMiddleware` in `app.ts`) enforces strict structure checks before route handlers: blocks NoSQL `$` operator keys (`$ne`, `$gt`), prototype-pollution keys (`__proto__`, `constructor`, `prototype`), NUL bytes, non-object JSON payloads, nesting depth > 20, nested query objects (`?search[$ne]=1`), and excessive query counts/lengths — returning `400 VALIDATION_ERROR` while preserving legitimate user strings and Drizzle parameterized SQL queries.
  - Web auth schemas trim emails safely, block NUL/control bytes, enforce password bounds, and `escapeJsonForHtmlScript` prevents XSS in SSR state injection.
- **Demonstrate / Test:** `npx vitest run packages/shared/src/input-sanitization.test.ts apps/server/src/http/input-security.test.ts apps/web/src/auth/schemas.test.ts`.
- **Viva summary:** _"We combine Drizzle parameterized SQL queries, shared Zod schemas, SSR script escaping, and global Express structural guards that reject NoSQL operators, prototype pollution keys, and oversized inputs cleanly with HTTP 400 without corrupting valid punctuation."_

### 4. Transactions — PostgreSQL

- **Files:** [`apps/server/src/monitors/monitor-service.ts`](../apps/server/src/monitors/monitor-service.ts), [`apps/server/src/monitoring/monitoring-store.ts`](../apps/server/src/monitoring/monitoring-store.ts), [`apps/server/src/billing/billing-service.ts`](../apps/server/src/billing/billing-service.ts), [`tests/integration/transactions.test.ts`](../tests/integration/transactions.test.ts)
- **How it works:** Multi-table mutations execute inside real PostgreSQL `db.transaction(async (tx) => ...)` blocks — creating monitors + encrypted headers, recording checks + incidents + outbox rows, and atomically persisting billing webhook events + order status + `PRO` subscription entitlement. On any constraint or validation failure mid-transaction, PostgreSQL rolls back all writes so zero partial rows remain.
- **Demonstrate / Test:** `tests/integration/transactions.test.ts` (commit + forced-failure rollback verification in Testcontainers PostgreSQL).
- **Viva summary:** _"Related PostgreSQL writes wrap in a real `db.transaction`; if inserting encrypted headers or validating a webhook order fails mid-way, Postgres rolls back every preceding write atomically."_

### 5. Containerization with Docker

- **Files:** [`.dockerignore`](../.dockerignore), [`apps/server/Dockerfile`](../apps/server/Dockerfile), [`apps/web/Dockerfile`](../apps/web/Dockerfile), [`apps/web/nginx.conf`](../apps/web/nginx.conf), [`docker-compose.yml`](../docker-compose.yml), [`apps/server/src/docker-config.test.ts`](../apps/server/src/docker-config.test.ts)
- **How it works:** Multi-stage `node:26-alpine` backend image builds `@rain/shared` + `@rain/server`, installs only production dependencies (`npm ci --omit=dev`), runs as non-root `USER rain`, excludes `.env`/secrets via `.dockerignore`, and checks `/healthz`. Web image builds Vite static + SSR assets into unprivileged `nginxinc/nginx-unprivileged` proxying `/api/` and WebSocket `/ws`. `docker-compose.yml` coordinates Postgres 17, Redis 7, Mongo 7.0, API, Worker, and Web behind health checks.
- **Demonstrate / Test:** `docker compose up --build` (on a Docker host); statically verified via `npx vitest run apps/server/src/docker-config.test.ts`.
- **Viva summary:** _"Multi-stage Docker builds keep runtime images lean with non-root users, health checks, and `.dockerignore` excluding secrets, orchestrated reproducibly alongside Postgres, Redis, and Mongo in Docker Compose."_

### 6. Caching with Redis

- **Files:** [`apps/server/src/cache/redis-cache.ts`](../apps/server/src/cache/redis-cache.ts), [`apps/server/src/cache/redis-cache.test.ts`](../apps/server/src/cache/redis-cache.test.ts), [`apps/server/src/analytics/analytics-service.ts`](../apps/server/src/analytics/analytics-service.ts), [`apps/server/src/status-pages/status-page-service.ts`](../apps/server/src/status-pages/status-page-service.ts)
- **How it works:** `createRedisCache` (`ioredis`) caches read-heavy `AnalyticsOverview`, per-monitor metrics (`ANALYTICS_CACHE_TTL_SECONDS`, default `30s`), and public status page payloads (`15s` TTL). Mutations invalidate caches cleanly — using atomic per-owner version bump keys (`INCR rain:v1:analytics:ver:{ownerId}`) for O(1) analytics invalidation and targeted key deletes for status page slugs. When Redis is down or unconfigured, requests fail open safely to PostgreSQL without crashing.
- **Demonstrate / Test:** `npx vitest run apps/server/src/cache/redis-cache.test.ts`.
- **Viva summary:** _"Read-heavy analytics and public status endpoints read-through Redis with short TTLs and O(1) versioned invalidation on writes, while failing open to PostgreSQL if Redis is unreachable."_

### 7. WebSocket / Real-Time Communication

- **Files:** [`apps/server/src/realtime/ws-hub.ts`](../apps/server/src/realtime/ws-hub.ts), [`apps/server/src/realtime/ws-hub.test.ts`](../apps/server/src/realtime/ws-hub.test.ts), [`packages/shared/src/realtime.ts`](../packages/shared/src/realtime.ts), [`apps/web/src/features/realtime/use-realtime.ts`](../apps/web/src/features/realtime/use-realtime.ts), [`apps/web/src/features/realtime/use-realtime.test.tsx`](../apps/web/src/features/realtime/use-realtime.test.tsx), [`apps/web/src/components/app-shell.tsx`](../apps/web/src/components/app-shell.tsx)
- **How it works:** `createRealtimeHub` (`ws` in `noServer` mode at `/ws`) authenticates via a first `{ type: 'auth', token }` frame (verified with Supabase JWT), enforces per-user (`10`) and global (`1000`) socket caps + 30s `ping`/`pong` heartbeats, and indexes sockets strictly by `ownerId` so check/incident/billing events never leak across users. A Redis Pub/Sub bridge relays worker events to API sockets across processes, and the React hook invalidates TanStack Query caches and reconnects with exponential backoff.
- **Demonstrate / Test:** Header `Live` indicator in `/app`; tests `npx vitest run apps/server/src/realtime/ws-hub.test.ts apps/web/src/features/realtime/use-realtime.test.tsx`.
- **Viva summary:** _"Authenticated WebSocket connections at `/ws` subscribe strictly to each owner's tenant room, bridging worker check and incident events via Redis Pub/Sub to push live UI updates."_

### 8. Scheduled Jobs / Cron

- **Files:** [`apps/server/src/monitoring/cron-schedule.ts`](../apps/server/src/monitoring/cron-schedule.ts), [`apps/server/src/monitoring/cron-schedule.test.ts`](../apps/server/src/monitoring/cron-schedule.test.ts), [`apps/server/src/monitoring/scheduled-jobs.ts`](../apps/server/src/monitoring/scheduled-jobs.ts), [`apps/server/src/monitoring/scheduled-jobs.test.ts`](../apps/server/src/monitoring/scheduled-jobs.test.ts), [`apps/server/src/worker.ts`](../apps/server/src/worker.ts), [`apps/server/drizzle/0008_billing_and_cron.sql`](../apps/server/drizzle/0008_billing_and_cron.sql)
- **How it works:** Extends RAIN's existing `worker` process instead of adding a competing scheduler. Uses a timezone-aware 5-field cron parser (`Intl.DateTimeFormat` handling UTC & regional timezones) paired with PostgreSQL `scheduled_jobs` rows (`FOR UPDATE SKIP LOCKED` + lease tokens) so horizontal workers never duplicate cron runs, process restarts preserve pending `next_run_at` schedules, and job exceptions are isolated and logged cleanly. Runs `prune_expired_monitor_checks` (`CHECK_RETENTION_CRON`) to clean aged check history safely.
- **Demonstrate / Test:** `npx vitest run apps/server/src/monitoring/cron-schedule.test.ts apps/server/src/monitoring/scheduled-jobs.test.ts`.
- **Viva summary:** _"Persistent cron schedules extend the existing monitoring worker using PostgreSQL `SKIP LOCKED` leases and timezone-aware `nextCronRun` calculations, ensuring crash recovery, zero duplicate runs, and isolated failure logging."_

### 9. Server-Side Rendering (SSR)

- **Files:** [`apps/web/src/entry-server.tsx`](../apps/web/src/entry-server.tsx), [`apps/web/src/entry-server.test.tsx`](../apps/web/src/entry-server.test.tsx), [`apps/server/src/ssr/status-page-ssr.ts`](../apps/server/src/ssr/status-page-ssr.ts), [`apps/server/src/ssr/status-page-ssr.test.ts`](../apps/server/src/ssr/status-page-ssr.test.ts), [`apps/web/src/main.tsx`](../apps/web/src/main.tsx), [`apps/web/src/features/status-pages/api.ts`](../apps/web/src/features/status-pages/api.ts), [`apps/web/src/features/status-pages/status-view.tsx`](../apps/web/src/features/status-pages/status-view.tsx)
- **Architectural Trade-off:** Authenticated `/app/*` routes stay client-rendered because they rely on browser Supabase session storage (`localStorage` tokens) and private per-user API calls. **Public Status Pages (`/status/:slug`)** genuinely benefit from SSR (immediate uptime content, link previews/SEO metadata, zero auth cookie dependency) without disrupting authentication.
- **How it works:** Express `GET /status/:slug` queries `statusPageService.publicView(slug)` (Redis-cached), renders HTML via React 19 `renderToString` (`dist-server/entry-server.js` or semantic fallback), injects XSS-escaped `window.__RAIN_SSR_DATA__` (`escapeJsonForHtmlScript`), and the client hydrates via `hydrateRoot` + TanStack Query `initialData` with `suppressHydrationWarning` on locale `<time>` elements.
- **Demonstrate / Test:** `npx vitest run apps/server/src/ssr/status-page-ssr.test.ts apps/web/src/entry-server.test.tsx` and `npm run build` (builds client + SSR bundle).
- **Viva summary:** _"We apply SSR selectively to public status pages (`/status/:slug`) using React `renderToString` and escaped `initialData` hydration for fast SEO-friendly loads, while keeping private authenticated dashboards cleanly client-side."_

### 10. Payment Gateway Integration (Sandbox / Test Mode)

- **Files:** [`packages/shared/src/billing.ts`](../packages/shared/src/billing.ts), [`apps/server/src/billing/payment-gateway.ts`](../apps/server/src/billing/payment-gateway.ts), [`apps/server/src/billing/billing-repository.ts`](../apps/server/src/billing/billing-repository.ts), [`apps/server/src/billing/billing-service.ts`](../apps/server/src/billing/billing-service.ts), [`apps/server/src/billing/billing-routes.ts`](../apps/server/src/billing/billing-routes.ts), [`apps/server/src/billing/billing.test.ts`](../apps/server/src/billing/billing.test.ts), [`apps/web/src/features/billing/billing-page.tsx`](../apps/web/src/features/billing/billing-page.tsx), [`apps/web/src/features/billing/billing-page.test.tsx`](../apps/web/src/features/billing/billing-page.test.tsx)
- **How it works:** Integrates workspace upgrades (`FREE` 25 monitors → `PRO` 100 monitors at server-enforced `$19.00` USD) strictly in `SANDBOX` or `STRIPE_TEST` (`sk_test_...`) mode, rejecting live `sk_live_` keys at startup. Checkout creation, price calculation, session verification, and webhook HMAC-SHA256 verification (`crypto.timingSafeEqual` on raw request bytes) run solely server-side inside PostgreSQL transactions with unique `(provider, provider_event_id)` webhook deduplication in `billing_webhook_events`.
- **Demonstrate / Test:** Navigate to Account Menu → **Plan & Billing** (`/app/billing`); tests `npx vitest run apps/server/src/billing/billing.test.ts apps/web/src/features/billing/billing-page.test.tsx`.
- **Viva summary:** _"Server-side checkout creation and HMAC-signed webhooks enforce test-mode pricing, reject live keys, and update orders and PRO monitor quota inside one idempotent PostgreSQL transaction."_
