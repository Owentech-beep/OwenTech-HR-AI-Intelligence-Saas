# M2 plan — Authentication, tenancy, RLS and audit

Status: **approved, with decisions recorded in §9**. Source: `docs/implementation-roadmap.md` M2, Technical Spec §5–§7, §16, ADR-003/004/009.

## 1. Request in one sentence

Let a signed-in Supabase user reach only the company they belong to, with permissions set by their role, enforced twice (API + Postgres RLS), and record every consequential action in an audit log.

Roles affected: platform owner (OwenTech), company admin, HR manager, line manager, employee.

## 2. Scope verdict

**In scope (M2):** the tables `companies`, `user_profiles`, `company_memberships`, `audit_events`, `plan_catalog`, `tenant_subscriptions`; JWT verification; server-side tenant context; RBAC module; RLS; suspended-company block; invitations and member management; platform-owner create/suspend company; audit writer; tenant-isolation tests.

**Out of scope:** documents/storage (M3), anything AI (M4–M5), HR requests (M6), quota enforcement and usage dashboards (M7: M2 only creates the plan tables, it doesn't enforce them), billing provider integration, departments/locations/directory (Phase 2+), and web UI beyond a minimal sign-in + "who am I" page.

## 3. User stories

1. As a **platform owner**, I want to create a company workspace and its first company admin, so I can onboard a customer.
2. As a **platform owner**, I want to suspend/reactivate a company, so an unpaid or terminated customer loses access immediately.
3. As a **company admin**, I want to invite people by email with a role, so my staff can join.
4. As a **company admin**, I want to list members and change their role or deactivate them, so access stays correct when people move or leave.
5. As an **HR manager**, I want to invite employees (if allowed), so onboarding doesn't wait for the admin.
6. As **any member**, I want `GET /me` to show my profile, company and role, so the app shows the right screens.
7. As **OwenTech**, I want every consequential action audited with minimal metadata, so we can investigate incidents without storing employee content.

## 4. Acceptance criteria (Given/When/Then)

**Authentication**

- Given no/expired/forged/wrong-issuer JWT, when any `/api/v1` route except health is called, then `401 UNAUTHENTICATED` with the standard error envelope.
- Given a valid JWT for a user with no active membership, when calling `/me`, then `200` with `memberships: []`, and tenant routes return `403 NO_ACTIVE_MEMBERSHIP`.

**Tenant context**

- Given a user in Company A, when they send `X-Company-Id`/`company_id` for Company B (header, query or body), then `403 TENANT_MISMATCH` and an audit event `security.tenant_mismatch`; no Company B data is returned.
- Given a user with memberships in two companies, when they don't select one, then the API rejects tenant routes with `409 COMPANY_SELECTION_REQUIRED` (selection is validated against their own memberships, never trusted blindly).
- Every tenant repository function takes a `TenantContext`; there is no tenant query without it (lint/type-enforced).

**RLS (database layer, tested without the API)**

- Given a DB session with `app.company_id = A`, when selecting/updating/deleting rows of Company B in any tenant table, then 0 rows are affected.
- Given no `app.company_id` set, then tenant tables return 0 rows (fail closed).
- The API's runtime DB role is not table owner and has no `BYPASSRLS`.

**RBAC**

- Employee/line manager calling `POST /company/invitations` or `PATCH /company/members/:id` → `403 FORBIDDEN`.
- Company admin calling platform routes (`/platform/companies…`) → `403`.
- A company admin cannot demote/deactivate the **last** active company admin → `409 LAST_ADMIN`.
- Nobody can grant a role higher than their own.

**Suspension**

- Given Company A is `suspended` or `cancelled`, when its members call any tenant route, then `403 COMPANY_SUSPENDED`; `/me` still works and shows the status.

**Invitations**

- Inviting an email already active in the company → `409 ALREADY_MEMBER`; re-inviting a pending invite is idempotent (no duplicate rows, no second email within a cooldown).
- Invitation role ∈ {`company_admin`, `hr_manager`, `line_manager`, `employee`}; `platform_owner` is never invitable.
- Accepting an invite binds the membership to the authenticated user whose verified email matches; mismatched email → `403`.

**Audit**

- Events written for: company created/suspended/reactivated, invitation sent/accepted/revoked, membership role changed/deactivated, tenant mismatch attempt, platform-owner access.
- `metadata_json` passes an allowlist per action; unknown keys are dropped; no emails in metadata beyond what the action needs (hashed where possible), no tokens.
- Audit rows are append-only (no UPDATE/DELETE for the API role).

## 5. Edge cases and safety

- Same email invited to two companies → two memberships, separate contexts.
- User deleted in Supabase Auth → membership treated as inactive.
- Role change takes effect on the next request (memberships are loaded per request; no role cached in the JWT).
- Race: two admins demote each other at once → last-admin check runs inside a transaction with row locks.
- Platform owner reading a tenant's data: **not built in M2**. Only create/suspend/list companies (aggregate data). "Exceptional, reason-coded support access" is deferred and stays denied.
- No sensitive fields: `user_profiles` holds only `full_name` + `email`. No phone, ID number or job title in M2.
- Error messages never confirm whether an email exists in another company.

## 6. Data model and API changes

**Migrations** (`database/migrations/`, plain SQL, Drizzle schema in `apps/api/src/db/schema/` for typed queries):

1. `0001_roles_and_helpers.sql`: `app_api` runtime role (NOLOGIN, used via `SET ROLE` or its own login), helper functions `app.current_company_id()` / `app.current_user_id()` reading `current_setting(..., true)`.
2. `0002_core_tenancy.sql`: `companies`, `user_profiles`, `company_memberships` (unique `(company_id, user_id)`, composite unique `(company_id, id)`), `company_invitations` (**new, not in spec list: see Q3**), `platform_admins` (**new: see Q2**).
3. `0003_audit.sql`: `audit_events` + append-only grants.
4. `0004_plans.sql`: `plan_catalog` (decimal ZAR, versioned), `tenant_subscriptions`. Seed rows are **placeholders** pending Owen's pricing decision (PRD §14 Q3).
5. `database/policies/*.sql`: RLS enabled + forced on every tenant table; policies keyed on `app.current_company_id()`.

**API** (`/api/v1`):

- `GET /me`
- `GET /company`, `PATCH /company` (name, timezone only)
- `GET /company/members`, `PATCH /company/members/:membershipId`
- `POST /company/invitations`, `DELETE /company/invitations/:id`, `POST /invitations/accept`
- `POST /platform/companies`, `GET /platform/companies`, `POST /platform/companies/:id/suspend`, `POST /platform/companies/:id/reactivate`

**Middleware chain:** request-id → authenticate (JWKS verify) → resolve memberships → tenant context (+ mismatch check) → suspended block → `requirePermission(…)` → route → DB transaction with `SET LOCAL app.company_id/app.user_id`.

**Shared (`packages/shared`):** role enum, permission map (spec §6 table) as one module, Zod request/response schemas for the routes above, new error codes.

**Web (minimal):** Supabase sign-in (email magic link), call `/me`, show company + role. Uses only the anon key (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`), which is designed to be public.

## 7. Owner split (no overlapping folders)

| Owner | Folders                                                                                 |
| ----- | --------------------------------------------------------------------------------------- |
| Lead  | `packages/shared` (roles, permissions, schemas, error codes), integration, final review |
| BE    | `database/`, `apps/api/src/{db,middleware,modules}`, `tests/tenant-isolation/`          |
| FE    | `apps/web/src` (sign-in + `/me` page only)                                              |
| SEC   | Read-only review of migrations, policies and middleware before PR                       |

Order: Lead does shared contracts first → BE and FE in parallel → SEC review → fixes → PR.

## 8. Tests

- **Unit:** JWT verifier (expired, wrong issuer/audience, bad signature, `alg: none`); tenant resolver (0/1/many memberships, mismatch); permission map (every role × capability in the spec table); last-admin rule; audit metadata allowlist.
- **Integration (dev Supabase, `npm run test:integration`):** RLS per table with two seeded companies (A/B) in a transaction that is rolled back; fail-closed with no context; audit append-only; API role lacks BYPASSRLS.
- **Tenant isolation (`tests/tenant-isolation/`):** for each M2 resource (company, members, invitations, audit, subscriptions), Company A user tries B's IDs via path, query, body and header → all denied.
- **API (Supertest):** each route × each role, suspended company, unauthenticated.
- Exit: 100% cross-tenant attempts denied; SEC review has no open high findings.

## 9. Decisions (Owen, 2026-12-11)

Items 1–3 and 6 were answered by Owen. Items 4, 5 and 7 use the proposed defaults unless Owen changes them.

1. **Migrations → decided:** `npm run db:migrate` applies `database/migrations/*.sql` in order (tracked in `public.schema_migrations`), reading `DATABASE_URL` from the local, git-ignored env file. Claude may run it against the **dev** project only. The Supabase MCP stays read-only and is used to verify the result.
2. **Platform owner → decided:** `platform_admins` table, managed by Owen via SQL only, checked on the server and audited.
3. **Invitations → decided:** Supabase built-in invite email (server-side, service-role key) plus our own `company_invitations` table for role and status. Dev only; Resend replaces it in M8.
4. **HR managers inviting → default:** may invite `employee` and `line_manager` only. Per-company setting, default on.
5. **Plan seed rows → default:** Essential/Professional/Business with the PRD draft prices, `status = 'draft'`, not enforced until M7.
6. **ADRs → decided:** ADR-001 to ADR-004 and ADR-009 marked Accepted.
7. **Web sign-in → default:** email magic link only in M2.

## 10. Security review (2026-12-12)

Read-only review of the full M2 diff against the threat model (T1, T3, T10, T11, T15, T16), including live
privilege checks on the dev database. **No High findings.**

| ID  | Finding                                                                                              | Status                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Invitation accept trusted the JWT's email claim without checking it was confirmed                    | **Fixed**: migration `0006` reads the email from `auth.users` and requires `email_confirmed_at`                                                                                                    |
| M2  | API logged in as `postgres` (BYPASSRLS, table owner); isolation relied on every query switching role | **Fixed in code**: migration `0007` adds the restricted `app_api_login` role; API refuses to start in staging/production on a bypass role, warns in development. **Owen: switch dev over (below)** |
| M3  | Database errors logged query parameters (emails, user ids) and the database host                     | **Fixed**: logger error serializer keeps type, SQLSTATE and object names only                                                                                                                      |
| M4  | No rate limiting (T16)                                                                               | **Fixed**: per-IP, per-user, per-company invitation, accept and tenant-mismatch-audit limits (in memory; move to Postgres/Redis before running more than one API instance)                         |
| L1  | Suspension reason stored in audit metadata without the email/token filter                            | Open (platform-owner input only)                                                                                                                                                                   |
| L2  | Invitations could be accepted into a suspended company                                               | **Fixed** in `0006`                                                                                                                                                                                |
| L3  | Any member can write a company-less audit row attributed to themselves                               | Open (noise only, no leak)                                                                                                                                                                         |
| L4  | `0003_audit.sql` comment names a non-existent file                                                   | Won't fix: applied migrations are checksum-locked                                                                                                                                                  |

**Switching the API to `app_api_login` (dev; repeat for staging/production at setup):**

1. In the Supabase SQL editor: `alter role app_api_login with login password '<long random password>';`
2. In the local `.env`: copy the current `DATABASE_URL` into `MIGRATION_DATABASE_URL`, then set `DATABASE_URL` to the
   same pooler string with user `app_api_login.<project-ref>` and the new password.
3. `npm run dev`: the API logs a warning at startup if it is still on a role that bypasses RLS.

Open question from the review: is "Confirm email" on in Supabase Auth for each project (it should be).

**Invitation acceptance (added to M2 by Owen, 2026-12-12):** `/auth/confirm` + `/accept-invitation` pages,
`GET /invitations/:id` preview (migration `0008`), lifecycle tests on all three layers. Reference and the
one-time Supabase dashboard setup (redirect URLs; email templates optional until custom SMTP): `docs/api.md`.
