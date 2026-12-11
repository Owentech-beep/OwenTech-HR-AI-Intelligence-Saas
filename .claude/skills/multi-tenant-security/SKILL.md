---
name: multi-tenant-security
description: Tenant context, PostgreSQL row-level security, RBAC, data ownership and cross-tenant tests for OwenTech HR Intelligence. Use when adding or changing any table, query, repository, API route, storage path or role permission.
---

# Multi-tenant security

## When to use

Any change touching data access: new table, migration, repository function, route, storage object, background job or permission.

## Files to inspect

- `docs/architecture-decisions.md` ADR-004
- `docs/threat-model.md` T1–T3, T9, T15, T20
- `apps/api/src/**/tenant*`, `apps/api/src/**/rbac*` / permissions module
- `database/migrations/`, `database/policies/`
- `tests/tenant-isolation/`

## Workflow

1. **Tenant context:** the route must get `TenantContext { companyId, userId, role, membershipId }` from middleware that verified the JWT and loaded an _active_ membership in an _active/trial_ company. Never read `company_id` from body, query or params for authorisation.
2. **Repository:** every function on a tenant table takes `ctx: TenantContext` and puts `company_id = ctx.companyId` in the SQL. No unscoped helpers.
3. **Schema:** table has `company_id uuid not null`, index leading with `company_id`, composite FK `(company_id, x_id)` where practical.
4. **RLS:** `alter table … enable row level security; force row level security;` plus policies using `current_setting('app.company_id', true)::uuid`. The API sets `SET LOCAL app.company_id/app.user_id` per transaction. Add policy SQL to `database/policies/`.
5. **RBAC:** permissions come from the single permission map (spec §6 table). Check role at the route _and_ scope rows in the query (e.g. employee sees own requests only).
6. **Lookups by ID:** return 404 (not 403) for other tenants' IDs so existence isn't leaked.
7. **Storage:** paths are generated server-side as `<company_id>/<document_id>/<filename>`; sign URLs only after ownership check; short expiry.
8. **Platform owner:** separate role, aggregate data only by default; exceptional content access is reason-coded and audited.
9. **Tests:** add Company A vs Company B cases for read, list, update, delete and search on the new resource; employee-vs-admin route tests; suspended company test.

## Review checklist

- [ ] No client-supplied tenant ID used for authorisation
- [ ] `company_id` filter in SQL (not post-filtering in JS)
- [ ] RLS enabled + forced + policy present
- [ ] Service-role key not used for user-driven queries
- [ ] Cross-tenant + role tests added and passing
- [ ] Audit event for consequential actions

## Completion criteria

Checklist fully ticked, isolation tests run and pass (report the command and output).
