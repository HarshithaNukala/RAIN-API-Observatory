# RAIN API Observatory — Viva Reference (3 Core Concepts)

Quick-reference guide for the three Viva assessment concepts integrated into RAIN API Observatory.
For the full 17-concept audit, see [kalvium-concept-mapping.md](kalvium-concept-mapping.md).

---

## 1. LLM API Integration

### What it is

Server-side integration with an external Large Language Model (**Google Gemini** `generateContent` REST API) to analyze API outages and generate structured troubleshooting hypotheses grounded in real monitoring telemetry.

### Where it is implemented & relevant files

- **Provider adapter (modular interface):** [`apps/server/src/ai/gemini-client.ts`](../apps/server/src/ai/gemini-client.ts) (`createGeminiClient`, `IncidentLlmProvider`)
- **Versioned prompt builder & redaction:** [`apps/server/src/ai/prompt-builder.ts`](../apps/server/src/ai/prompt-builder.ts) (`AI_ANALYSIS_PROMPT_VERSION = 'incident-analysis-v1'`, `buildIncidentAnalysisPrompt`, `sanitizePromptText`)
- **Service orchestration:** [`apps/server/src/ai/ai-analysis-service.ts`](../apps/server/src/ai/ai-analysis-service.ts) (`createAiAnalysisService`)
- **Express routes & rate limiters:** [`apps/server/src/ai/ai-analysis-routes.ts`](../apps/server/src/ai/ai-analysis-routes.ts) (`GET/POST /api/v1/incidents/:incidentId/ai-analyses`, `PATCH/DELETE .../:analysisId`)
- **Shared Zod contract:** [`packages/shared/src/ai-analysis.ts`](../packages/shared/src/ai-analysis.ts) (`AiStructuredAnalysisSchema`)
- **Frontend integration:** [`apps/web/src/features/incidents/ai-analysis-api.ts`](../apps/web/src/features/incidents/ai-analysis-api.ts) & [`incident-ai-panel.tsx`](../apps/web/src/features/incidents/incident-ai-panel.tsx) inside `IncidentDetailPage`
- **Tests:** [`apps/server/src/ai/ai-analysis.test.ts`](../apps/server/src/ai/ai-analysis.test.ts), [`ai-analysis-routes.test.ts`](../apps/server/src/ai/ai-analysis-routes.test.ts), [`apps/web/src/features/incidents/incidents.test.tsx`](../apps/web/src/features/incidents/incidents.test.tsx)

### How it works

1. On an incident detail screen (`/app/incidents/:incidentId`), the user clicks **Generate AI Analysis** (optionally adding a focus question).
2. Express authenticates the Supabase JWT (`requireAuth`) and enforces per-IP + per-user rate limits (`createAiRateLimiters`).
3. PostgreSQL retrieves owner-scoped incident, monitor, and recent check telemetry via SQL JOINs (`findAnalysisContext` in `incident-repository.ts`) without selecting `monitor_headers` or encrypted `request_body_*` columns.
4. `buildIncidentAnalysisPrompt` strips URL query strings (`sanitizeUrlForLog`) and credential patterns (`sanitizePromptText`).
5. `createGeminiClient` calls Gemini over HTTPS using `x-goog-api-key` (server-only env var `GEMINI_API_KEY`), `AbortController` timeout (20 s), and `responseMimeType: 'application/json'` + `responseSchema`.
6. The JSON response is validated against `AiStructuredAnalysisSchema` (Zod); invalid/empty/timed-out responses fail safely with `502 AI_PROVIDER_ERROR`. Valid analyses are stored and rendered without modifying monitor health or incident state.

### Why it was implemented this way

- Keeps `GEMINI_API_KEY` exclusively on the backend and prevents credential leakage.
- Decouples the service from Gemini via the `IncidentLlmProvider` interface so another LLM provider can replace it cleanly.
- Fails gracefully (`503 AI_NOT_CONFIGURED` / UI unavailable banner) when `GEMINI_API_KEY` or `MONGODB_URI` is absent.

### How to demonstrate it

- Open any incident page (`/app/incidents/:incidentId`), show the **AI Incident Analysis** panel (loading, success, error, unavailable states), or run `npx vitest run apps/server/src/ai apps/web/src/features/incidents/incidents.test.tsx`.

### Viva explanation

> "RAIN integrates Google Gemini strictly on the Express backend behind JWT authentication and per-user rate limits. Before sending telemetry, PostgreSQL JOINs gather only safe incident and check metrics while stripping URL query strings and headers. Gemini returns structured JSON constrained by a schema, which Zod validates before returning advisory root-cause hypotheses to the incident UI."

---

## 2. JavaScript — Hoisting

### What it is

JavaScript's scoping rule where variable and function declarations are registered when entering a scope, before line-by-line execution begins—determining what happens if a binding is accessed above its declaration line.

### Where it is implemented & relevant files

- **Interactive frontend page (lazy-loaded route `/learn/javascript-hoisting`):**
  - [`apps/web/src/examples/hoisting/hoisting-demos.ts`](../apps/web/src/examples/hoisting/hoisting-demos.ts) (`runFunctionDeclarationDemo`, `runVarDemo`, `runTemporalDeadZoneDemo`, `runFunctionExpressionDemo`)
  - [`apps/web/src/examples/hoisting/hoisting-lesson-page.tsx`](../apps/web/src/examples/hoisting/hoisting-lesson-page.tsx) (`HoistingLessonPage`)
  - [`apps/web/src/router.tsx`](../apps/web/src/router.tsx)
- **Backend executable module:** [`apps/server/src/examples/js-fundamentals.ts`](../apps/server/src/examples/js-fundamentals.ts) (`demonstrateFunctionHoisting`)
- **Tests:** [`hoisting-demos.test.ts`](../apps/web/src/examples/hoisting/hoisting-demos.test.ts) (18 tests), [`hoisting-lesson-page.test.tsx`](../apps/web/src/examples/hoisting/hoisting-lesson-page.test.tsx) (4 tests), [`js-fundamentals.test.ts`](../apps/server/src/examples/js-fundamentals.test.ts)

### How it works

- **Function declarations:** Bound and initialized with the complete function object at scope entry, so `formatLatencyLabel(250)` succeeds above its declaration (`"250 ms"`).
- **`var`:** Function-scoped and initialized to `undefined` at entry; reading early returns `undefined` instead of throwing, and block scope is ignored.
- **`let` / `const`:** Block-scoped and hoisted into the **Temporal Dead Zone (TDZ)** uninitialized until their line executes; early reads throw `ReferenceError` (proven also by inner-block shadowing not falling back to an outer `const`).
- **Function expressions / arrow functions:** Only the variable binding hoists—`const`/`let` throws `ReferenceError` in the TDZ while `var` is `undefined` and throws `TypeError` when called early.
- `observe()` wraps each step in `try/catch` so TDZ and `TypeError` demonstrations never crash the app.

### Why it was implemented this way

- Isolated from RAIN's production monitoring logic (and excluded from main navigation + code-split via React Router `lazy`) so RAIN production code stays strict (`no-var`, `let`/`const` only) while offering live, interactive browser verification.

### How to demonstrate it

- Start `npm run dev` and visit `http://localhost:5173/learn/javascript-hoisting` (no sign-in required), click **Run the demos again**, or run `npx vitest run apps/web/src/examples apps/server/src/examples`.

### Viva explanation

> "JavaScript hoisting is the behavior where declarations are processed before code execution within their scope. Function declarations can be called before their definition. Variables declared with `var` are hoisted and initialized with `undefined`, while `let` and `const` are hoisted but remain in the Temporal Dead Zone until initialized."

---

## 3. Schema Modeling (PostgreSQL & Drizzle ORM)

### What it is

Relational entity modeling in PostgreSQL using Drizzle ORM (`pgTable`, constraints, indexes, triggers, RLS, and typed `relations`) to enforce ownership, state invariants, and data integrity at the database boundary.

### Where it is implemented & relevant files

- **Drizzle schema & typed relations (11 tables):** [`apps/server/src/db/schema.ts`](../apps/server/src/db/schema.ts)
- **SQL migrations (versioned 0000–0007):** [`apps/server/drizzle/`](../apps/server/drizzle/)
- **Schema modeling verification tests:** [`apps/server/src/db/schema.test.ts`](../apps/server/src/db/schema.test.ts)
- **Database integration tests:** [`tests/integration/incidents.test.ts`](../tests/integration/incidents.test.ts), [`monitors.test.ts`](../tests/integration/monitors.test.ts), [`status-pages.test.ts`](../tests/integration/status-pages.test.ts)

### How it works

- **Core hierarchy & cascades:** `auth.users` → `profiles` (`id` PK/FK) → `monitors` (`owner_id` FK) → `monitor_headers`, `monitor_checks`, `incidents`, `monitor_notification_settings`, `status_pages`, and join table `status_page_monitors` (composite PK `(status_page_id, monitor_id)`). Cascading deletes ensure removing a monitor cleans up its headers, checks, incidents, and selections.
- **Deliberate decoupling for retention:** `incidents.trigger_check_id` and `resolved_by_check_id` are stored as UUIDs _without_ FKs to `monitor_checks` so expiring old check rows never blocks or breaks incident history.
- **Database-enforced invariants:**
  - Partial unique index `incidents_one_active_per_monitor_uq` (`WHERE status <> 'RESOLVED'`) prevents duplicate active incidents under worker concurrency.
  - Check constraints tie columns together (e.g., `monitors_lease_complete`, `monitors_request_body_complete`, `monitor_checks_latency_requires_response`, `incidents_resolved_consistent`).
  - PostgreSQL triggers keep `incident_events` append-only (`0005`) and block cross-tenant monitors on status pages (`0007`).
  - Row Level Security (`enableRLS()`) with no public policies locks all 11 tables to the API/worker database role.
- **Drizzle `relations(...)`:** Models 1-to-1 (`monitors` ↔ `monitor_notification_settings`), 1-to-many (`monitors` → `monitor_checks`), and many-to-many (`status_pages` ↔ `monitors` via `status_page_monitors`) directly in TypeScript.

### Why it was implemented this way

- PostgreSQL relational constraints enforce invariants even under multi-worker races, while Drizzle keeps TypeScript types, `@rain/shared` field bounds, and SQL migrations in a single source of truth.

### How to demonstrate it

- Show [`apps/server/src/db/schema.ts`](../apps/server/src/db/schema.ts) and run `npx vitest run apps/server/src/db/schema.test.ts` (and `npm run test:integration` where Docker is available).

### Viva explanation

> "RAIN models 11 PostgreSQL tables with Drizzle ORM using UUID primary keys, cascading foreign keys, composite keys on join tables, partial unique indexes to guarantee at most one active incident per monitor, and check constraints aligned with Zod validation. Check IDs on incidents intentionally omit foreign keys so old check history can expire without touching incidents."
