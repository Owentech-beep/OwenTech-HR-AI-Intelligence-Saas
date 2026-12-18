# Implementation roadmap

Source of truth for build order. Maps to Technical Spec §19. Each milestone is a gate: do not start the next until its exit criteria pass **and Owen has reviewed it**.

Owners: **Lead** (main Claude session), **SEC** (saas-security-reviewer), **BE** (backend-database-engineer), **AI** (ai-rag-engineer), **FE** (frontend-engineer).

---

## M0 — Repository, planning and Claude Code harness ✅ (done)

- Repo, `.gitignore`, `.env.example`, planning docs, `CLAUDE.md`, skills, slash commands, subagents, hooks, `.mcp.json` template.
- **Exit:** Owen reviews docs and `decisions-for-owen.md`.

## M1 — Application skeleton and CI ✅ (done — awaiting review)

**Owner:** Lead (BE + FE in parallel on separate folders)

- npm workspaces: `apps/web`, `apps/api`, `packages/shared` (shared lint/TS/Prettier config lives at the repo root instead of a `packages/config` package — simpler for now).
- Vite + React + TS + Tailwind shell with routing, auth-aware layout placeholder.
- Express + TS API: `/api/v1/health/live`, `/api/v1/health/ready`, error envelope (spec §14), request-ID middleware, structured logger with header redaction, security headers.
- Shared Zod schemas + types package.
- ESLint, Prettier, `tsc --noEmit`, Vitest, Supertest.
- GitHub Actions CI: format check, lint, typecheck, unit tests.
- **Exit:** `npm run lint && npm run typecheck && npm test` green locally and in CI; health endpoints tested; no secrets in client bundle (`VITE_` audit).

## M2 — Authentication, tenancy, RLS and audit (release gate) ✅ (done — merged 2026-12-12)

**Owner:** BE, reviewed by SEC

- Drizzle setup + SQL migrations in `database/migrations/`: `companies`, `user_profiles`, `company_memberships`, `audit_events`, `plan_catalog`, `tenant_subscriptions`.
- Supabase Auth JWT verification on the server (JWKS); membership resolution; **tenant context derived server-side** — client-supplied `company_id` ignored/rejected.
- RBAC permission map (spec §6 table) as one shared module.
- RLS enabled on every tenant table; policies in `database/policies/`.
- Suspended-company block middleware.
- Invitations: `POST /company/invitations`, member list/update; platform-owner company create/suspend.
- Audit event writer with allowlisted metadata.
- **Tests:** unit (tenant resolver, RBAC), integration against dev Supabase (RLS), `tests/tenant-isolation/` suite started (Company A vs B for every resource so far).
- **Exit:** 100% cross-tenant attempts denied; SEC review has no open high findings.

## M3 — Private storage and document ingestion ✅ (done — merged 2026-12-13, PR #6; plan: `docs/plans/m3-documents-ingestion.md`)

**Owner:** BE (storage, jobs) + AI (parsing, chunking)

- `knowledge_documents`, `document_chunks` (pgvector column, dimension fixed per ADR-006), `jobs` table (Postgres-backed queue).
- Signed upload URL → private bucket → validate MIME/size/magic bytes → ingestion job.
- PDF/DOCX extraction, page/section metadata, 500–800-token chunks with overlap.
- Status lifecycle `queued → processing → active|failed`; versions replace without leaving stale chunks.
- **Tests:** chunker unit tests, corrupt/encrypted/oversize file rejection, path-tampering, cross-tenant document access.
- **Exit:** sample handbook ingests to `active`; failures show admin-readable reason.

## M4 — Embeddings and tenant-filtered retrieval ✅ (done — merged 2026-12-13, PR #7; plan: `docs/plans/m4-embeddings-retrieval.md`)

**Owner:** AI

- `EmbeddingProvider` adapter (Voyage), batched + retried.
- Hybrid retrieval: pgvector similarity + Postgres FTS, **`company_id` and `status='active'` in the SQL WHERE**, relevance threshold.
- **Tests:** retrieval never returns another tenant's chunk (seeded collision test), threshold behaviour, archived docs excluded.
- **Exit:** retrieval quality spot-check on synthetic handbook.
- **Result (2026-12-13, `npm run knowledge:spot-check`, voyage-4-lite):** the right passage ranked first for 8/8
  answerable questions; scores 0.355–0.601 answerable vs 0.089–0.432 unanswerable, so the threshold was set to
  0.35 (no answerable question refused). Weak matches above it (e.g. "company car" → remote-work passage) are left
  to M5's citation check and evals. Follow-up for M5 evals: section-aligned chunks should separate scores better.

## M5 — AI assistant, citations, abstention, metering ✅ (done — merged 2026-12-13, PR #9)

**Owner:** AI (backend), FE (chat UI)

- `ChatModelProvider` adapter (Claude), fast/quality routing from config, routing decision logged.
- System prompt guardrails (spec §8.3); documents wrapped as untrusted data.
- Citation validation (IDs must belong to retrieved chunks for the same company); abstention + "Create HR request" escalation.
- `conversations`, `messages`, `message_citations`, `usage_events`; feedback endpoint.
- Timeouts, bounded retries, token caps, per-user/per-company rate limits.
- Chat UI with citations, abstention state, feedback buttons.
- **Tests:** citation validation unit tests, provider timeout/429 handling, AI eval set v1 (subset of §8.5).
- **Exit:** ≥80% eval questions cited-or-safely-abstained; zero invented citations.

## M6 — HR requests and notifications ✅ (done — merged 2026-12-13, PR #10; plan: `docs/plans/m6-hr-requests.md`)

**Owner:** BE + FE

- `hr_requests`, comments; create from chat or portal; triage/assign/resolve; employee sees own only.
- Filters (status, category, assignee, date); email notifications via Resend (configurable).
- **Tests:** RBAC (employee can't see others' requests), cross-tenant, status transitions.
- **Exit:** E2E: unsupported question → request → HR resolves.

## M7 — Plans, entitlements, usage and dashboards ✅ (done — merged 2026-12-14, PR #11; plan: `docs/plans/m7-plans-usage.md`)

**Owner:** BE + FE

- `plan_catalog` seeded with Essential/Professional/Business (versioned, in DB). Seat + AI-unit enforcement server-side.
- Weighted standard units from actual cost (versioned unit rate); 80%/100% warnings; hard stop unless paid block enabled.
- Company dashboard (spec PRD §5.5) and OwenTech operations dashboard (§5.6, aggregate only).
- **Tests:** quota enforcement, unit conversion, idempotent metering, platform-only endpoints.
- **Exit:** a tenant at 100% cannot trigger billable calls.

## M8 — Incident outbox and n8n alerts ✅ (done — merged 2026-12-14, PRs #12–#13; plan: `docs/plans/m8-incident-alerts.md`; the staging email check moves to M10)

**Owner:** BE

- `system_incidents`, `notification_outbox`; fingerprint dedupe; same-transaction outbox insert.
- Notifier worker: HMAC-signed + timestamped webhook, exponential backoff, dead-letter.
- `n8n/workflows/incident-alert.json` (no credentials) + `n8n/README.md`; sanitised email to `OWENTECH_ALERT_EMAIL`.
- **Tests:** payload sanitiser (no chat/doc text, tokens, stack traces), retry/dead-letter transitions, signature verification.
- **Exit:** `/simulate-incident` in staging delivers email or shows dead-letter.

## M9 — Hardening: security, AI evals, E2E (in progress on `feat/m9-hardening` — plan: `docs/plans/m9-hardening.md`)

**Owner:** SEC + Lead

- Full §8.5 eval set (10 cases) in `tests/ai-evals/`, scored.
- Spec §16 security tests complete; Playwright E2E for §16 journeys.
- Accessibility pass on key screens.
- **Exit:** all spec §18 technical-readiness items that don't need production are green.

## M10 — Staging deployment and pilot readiness (**done 2026-12-18** — plan and results: `docs/plans/m10-staging.md`)

**Owner:** Lead, Owen approves

- Render (API + worker) and Vercel/Render static (web) **staging**; synthetic data only.
- `docs/deployment-runbook.md`, `docs/incident-runbook.md`, rollback tested, backup/restore documented.
- **Exit:** smoke tests + incident simulation pass in staging. Production requires Owen approval **and** POPIA/contract review (see `decisions-for-owen.md`).
- **Result (2026-12-18):** smoke tests 9/9, incident alert emailed, browser journeys 8/8 on staging, rollback 1 min 28 s, restore drill passed, uptime monitor alerting. Staging stays on Render's free tier until the first customer; then the paid pieces (separate worker, Claude credit, Resend, Voyage billing, Supabase Pro backups) and the production go-live with Owen's approval.

---

## Phase 2+ (gated on pilot evidence — do not start early)

| Module                      | Plan tier           | Notes                                                 |
| --------------------------- | ------------------- | ----------------------------------------------------- |
| Departments & locations     | Professional        | Tenant-scoped, RLS + isolation tests first            |
| Onboarding workflows        | Professional        | Versioned templates, runs, tasks                      |
| Leave-request routing       | Professional        | Human approver only; no balance/statutory calculation |
| HR ticketing improvements   | Professional        | Assignment rules, business-hour targets               |
| Document acknowledgements   | Business            | Not proof of legal understanding                      |
| Manager assistant           | Business            | Role-scoped                                           |
| Subscription billing        | All                 | After payment provider chosen                         |
| WhatsApp, integrations, SSO | Business/Enterprise | Separately scoped and costed                          |
