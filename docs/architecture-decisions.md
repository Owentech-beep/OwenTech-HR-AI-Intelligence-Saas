# Architecture decision records

Format: **Context → Decision → Consequences.** Status is *Proposed* until Owen approves; change a decision by adding a new ADR that supersedes it.

---

## ADR-001 Monorepo with npm workspaces — *Proposed*
**Context:** Spec §4 wants separate frontend, API, shared contracts, migrations and tests. npm 11 is installed; pnpm is not configured.
**Decision:** One Git repo with npm workspaces: `apps/web`, `apps/api`, `packages/shared`, `packages/config`, plus top-level `database/`, `tests/`, `n8n/`, `docs/`. No Turborepo/Nx yet.
**Consequences:** Simple to learn. Shared types live in one place. Can add a build orchestrator later if builds get slow.

## ADR-002 Dev/staging database on Supabase cloud — *Proposed*
**Context:** Docker is not installed (Windows 11 Home); the Supabase local stack needs Docker. The spec asks for separate local/staging/prod credentials.
**Decision:** Use a Supabase **cloud** project as the shared dev/staging database. Production will be a separate Supabase project created later. Unit tests run without a DB; integration/RLS tests run against the dev project with synthetic data only.
**Consequences:** No heavy local install; RLS, pgvector, Auth and Storage behave exactly as in production. Requires internet; free projects pause when idle. Integration tests must clean up after themselves and never use real employee data. Docker can be added later without code changes.

## ADR-003 Drizzle ORM with hand-written SQL migrations — *Proposed*
**Context:** Spec §2 asks to pick Prisma or Drizzle. We need RLS policies, pgvector columns/indexes and Postgres FTS, which are SQL-first features.
**Decision:** Drizzle for typed queries; migrations are versioned SQL files in `database/migrations/` (Drizzle-generated where possible, hand-edited for RLS/pgvector). One ORM only.
**Consequences:** Close to SQL — easier to reason about tenant filters and RLS. Slightly less "magic" than Prisma.

## ADR-004 Tenant isolation: server-derived context + RLS (defence in depth) — *Proposed*
**Context:** Cross-company leakage is the #1 product risk (spec §6 "hard release gate").
**Decision:**
1. API verifies the Supabase JWT, loads the active membership, and derives `company_id`. Client-supplied tenant IDs are ignored or rejected on conflict.
2. All tenant repository functions require a `TenantContext` argument — no "global" query helpers for tenant tables.
3. The API connects with a restricted role and sets `app.company_id` / `app.user_id` per transaction (`SET LOCAL`); RLS policies read these. The service-role key is used only for narrowly scoped platform jobs.
4. Composite foreign keys `(company_id, id)` where practical.
5. Cross-tenant test suite per resource family.
**Consequences:** Two independent layers must both fail before data leaks. Every new table needs `company_id`, RLS policy and isolation tests before merge.

## ADR-005 AI provider adapters and config-driven model routing — *Proposed*
**Context:** Models and prices change; spec §8.4 forbids hard-coded model IDs.
**Decision:** `ChatModelProvider` and `EmbeddingProvider` interfaces. Claude adapter reads `ANTHROPIC_MODEL_FAST` / `ANTHROPIC_MODEL_QUALITY`; routing thresholds, max tokens, timeouts in config. Each routing decision is logged with the reason.
**Consequences:** Provider swaps are config/adapter changes. Evals must be rerun when routing or models change.

## ADR-006 Embeddings: Voyage via adapter, fixed vector dimension — *Proposed*
**Context:** Claude has no embedding model; spec proposes `voyage-4-lite` provisionally.
**Decision:** Voyage adapter; the vector column dimension is set in the M3 migration to the chosen model's output dimension and documented. Changing models = new column/re-index migration.
**Consequences:** Re-indexing cost on model change; acceptable at pilot scale.

## ADR-007 Postgres-backed jobs and outbox — no Redis yet — *Proposed*
**Context:** Low initial volume; spec §13 says not to add Redis without need.
**Decision:** A `jobs` table claimed with `FOR UPDATE SKIP LOCKED`, idempotency keys, attempts, backoff, dead-letter. Same pattern for `notification_outbox`. Worker runs as a separate process entry point in `apps/api`.
**Consequences:** One fewer service to run and pay for. Revisit when measured throughput demands it.

## ADR-008 n8n is internal alerting only — *Proposed*
**Context:** Spec §3/§10 and n8n licence boundaries.
**Decision:** The API writes incidents and outbox rows; the notifier posts an HMAC-signed webhook to a private n8n workflow that emails OwenTech. n8n is never on the chat path, never a customer feature, never the workflow engine for customer HR processes.
**Consequences:** If n8n is down, incidents stay durable in the outbox and appear in the ops dashboard as retrying/dead-letter.

## ADR-009 Plan catalogue lives in the database — *Proposed*
**Context:** Prices and allowances are hypotheses that will change after pilots.
**Decision:** `plan_catalog` (versioned) holds price (ZAR, decimal), seat cap, AI unit allowance and feature flags. Backend reads entitlements from it; the frontend only displays what the API returns.
**Consequences:** Price/allowance changes need no redeploy; old tenants keep their plan version until migrated.

## ADR-010 Frontend: React + Vite + TypeScript + Tailwind — *Proposed*
**Context:** Spec §2 asks to choose Tailwind or a component system.
**Decision:** Tailwind CSS with a small set of in-repo components (headless primitives added only when needed, e.g. for accessible dialogs/menus).
**Consequences:** Fast dashboard building; consistent tokens in one config.

## ADR-011 Hosting — *Proposed (confirm at M10)*
**Decision:** API + worker on Render; web as a static site on Render or Vercel — pick one at M10 and document it. Staging first; production only with Owen's approval.
