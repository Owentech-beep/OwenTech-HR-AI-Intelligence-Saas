# Architecture decision records

Format: **Context → Decision → Consequences.** Status is _Proposed_ until Owen approves; change a decision by adding a new ADR that supersedes it.

---

## ADR-001 Monorepo with npm workspaces — _Accepted (Owen, 2026-12-11)_

**Context:** Spec §4 wants separate frontend, API, shared contracts, migrations and tests. npm 11 is installed; pnpm is not configured.
**Decision:** One Git repo with npm workspaces: `apps/web`, `apps/api`, `packages/shared`, `packages/config`, plus top-level `database/`, `tests/`, `n8n/`, `docs/`. No Turborepo/Nx yet.
**Consequences:** Simple to learn. Shared types live in one place. Can add a build orchestrator later if builds get slow.

## ADR-002 Dev/staging database on Supabase cloud — _Accepted (Owen, 2026-12-11)_

**Context:** Docker is not installed (Windows 11 Home); the Supabase local stack needs Docker. The spec asks for separate local/staging/prod credentials.
**Decision:** Use a Supabase **cloud** project as the shared dev/staging database. Production will be a separate Supabase project created later. Unit tests run without a DB; integration/RLS tests run against the dev project with synthetic data only.
**Consequences:** No heavy local install; RLS, pgvector, Auth and Storage behave exactly as in production. Requires internet; free projects pause when idle. Integration tests must clean up after themselves and never use real employee data. Docker can be added later without code changes.

## ADR-003 Drizzle ORM with hand-written SQL migrations — _Accepted (Owen, 2026-12-11)_

**Context:** Spec §2 asks to pick Prisma or Drizzle. We need RLS policies, pgvector columns/indexes and Postgres FTS, which are SQL-first features.
**Decision:** Drizzle for typed queries; migrations are versioned SQL files in `database/migrations/` (Drizzle-generated where possible, hand-edited for RLS/pgvector). One ORM only.
**Consequences:** Close to SQL — easier to reason about tenant filters and RLS. Slightly less "magic" than Prisma.

## ADR-004 Tenant isolation: server-derived context + RLS (defence in depth) — _Accepted (Owen, 2026-12-11)_

**Context:** Cross-company leakage is the #1 product risk (spec §6 "hard release gate").
**Decision:**

1. API verifies the Supabase JWT, loads the active membership, and derives `company_id`. Client-supplied tenant IDs are ignored or rejected on conflict.
2. All tenant repository functions require a `TenantContext` argument — no "global" query helpers for tenant tables.
3. The API connects with a restricted role and sets `app.company_id` / `app.user_id` per transaction (`SET LOCAL`); RLS policies read these. The service-role key is used only for narrowly scoped platform jobs.
4. Composite foreign keys `(company_id, id)` where practical.
5. Cross-tenant test suite per resource family.
   **Consequences:** Two independent layers must both fail before data leaks. Every new table needs `company_id`, RLS policy and isolation tests before merge.

## ADR-005 AI provider adapters and config-driven model routing — _Proposed_

**Context:** Models and prices change; spec §8.4 forbids hard-coded model IDs.
**Decision:** `ChatModelProvider` and `EmbeddingProvider` interfaces. Claude adapter reads `ANTHROPIC_MODEL_FAST` / `ANTHROPIC_MODEL_QUALITY`; routing thresholds, max tokens, timeouts in config. Each routing decision is logged with the reason.
**Consequences:** Provider swaps are config/adapter changes. Evals must be rerun when routing or models change.

## ADR-006 Embeddings: Voyage via adapter, fixed vector dimension — _Accepted (Owen, 2026-12-12)_

**Context:** Claude has no embedding model; spec proposes `voyage-4-lite` provisionally.
**Decision:** Voyage adapter; the vector column dimension is set in the M3 migration to the chosen model's output dimension and documented. Changing models = new column/re-index migration.
**M3:** `document_chunks.embedding extensions.vector(1024)` — 1024 is `voyage-4-lite`'s default output dimension (it also offers 256/512/2048). M4 must request exactly 1024 dimensions.
**Consequences:** Re-indexing cost on model change; acceptable at pilot scale.
**M4 (Owen, 2026-12-13):** chunks store `embedding_model`; a `document.embed` job re-embeds chunks whose model differs
(also used for the M3 backfill). Queries use `input_type: "query"`, passages `"document"`. Voyage vectors come back
normalised (length 1.0, measured on dev). **No vector index yet:** retrieval is an exact cosine scan within one
company's chunks (fast at pilot scale, never misses a match); an approximate HNSW index combined with the
`company_id` filter can silently drop results. Add one (with pgvector iterative scans) when measured latency needs it.

## ADR-007 Postgres-backed jobs and outbox — no Redis yet — _Accepted (Owen, 2026-12-12)_

**Context:** Low initial volume; spec §13 says not to add Redis without need.
**Decision:** A `jobs` table claimed with `FOR UPDATE SKIP LOCKED`, idempotency keys, attempts, backoff, dead-letter. Same pattern for `notification_outbox`. Worker runs as a separate process entry point in `apps/api`.
**M3:** the worker runs as its own RLS-bound role `app_worker`; `app.claim_next_job()` (SECURITY DEFINER) is its only cross-tenant access, and each job is then processed inside that job's company context. Leases (`locked_until`) recover jobs from a crashed worker.
**Consequences:** One fewer service to run and pay for. Revisit when measured throughput demands it.

## ADR-008 n8n is internal alerting only — _Proposed_

**Context:** Spec §3/§10 and n8n licence boundaries.
**Decision:** The API writes incidents and outbox rows; the notifier posts an HMAC-signed webhook to a private n8n workflow that emails OwenTech. n8n is never on the chat path, never a customer feature, never the workflow engine for customer HR processes.
**Consequences:** If n8n is down, incidents stay durable in the outbox and appear in the ops dashboard as retrying/dead-letter.

## ADR-009 Plan catalogue lives in the database — _Accepted (Owen, 2026-12-11)_

**Context:** Prices and allowances are hypotheses that will change after pilots.
**Decision:** `plan_catalog` (versioned) holds price (ZAR, decimal), seat cap, AI unit allowance and feature flags. Backend reads entitlements from it; the frontend only displays what the API returns.
**Consequences:** Price/allowance changes need no redeploy; old tenants keep their plan version until migrated.

## ADR-010 Frontend: React + Vite + TypeScript + Tailwind — _Proposed_

**Context:** Spec §2 asks to choose Tailwind or a component system.
**Decision:** Tailwind CSS with a small set of in-repo components (headless primitives added only when needed, e.g. for accessible dialogs/menus).
**Consequences:** Fast dashboard building; consistent tokens in one config.

## ADR-011 Hosting — _Accepted (M10, 2026-12-18)_

**Decision:** All three pieces on Render, region Frankfurt (closest to the Supabase projects in `eu-west-1`): the API as a web service, the worker as a background worker, and the web app as a Render static site (it supports our security headers and the single-page rewrite, so one dashboard and one generated `render.yaml` instead of a second provider). Deploys are a manual GitHub Actions workflow that migrates first, then calls Render's deploy hooks (`docs/deployment-runbook.md`). Staging first; production only with Owen's approval and the POPIA/contract review.
**Consequences:** Until the first customer (Owen, 2026-12-17) staging runs on Render's free plan: the worker runs inside the API (`RUN_WORKER_IN_API`, refused in production), the API sleeps after 15 idle minutes unless the uptime monitor keeps it awake, and `tier: "paid"` in `deploy/staging.json` switches back to a separate `0.5c-512mb` worker. Render replaces HSTS on `*.onrender.com` with its own stronger value; a custom domain later gets ours.

## ADR-012 Toolchain versions for M1 — _Accepted_

**Context:** TypeScript 7 (native compiler) is the latest release, but `typescript-eslint` 8.x supports TypeScript `<6.1` only.
**Decision:** Pin TypeScript to `~6.0` until `typescript-eslint` supports 7. Current majors: Vite 8, React 19, React Router 8, Express 5, Zod 4, Tailwind 4, Vitest 5, ESLint 10. The API is bundled with `tsup` (it inlines `@owentech/shared`, which ships TypeScript source); dev uses `tsx watch`. Shared lint/TypeScript/Prettier config lives at the repo root instead of a `packages/config` workspace.
**Consequences:** Revisit when `typescript-eslint` adds TypeScript 7 support (faster type-checking). Keep Node ≥ 22 (CI uses Node 24).
