---
name: deployment-and-release
description: Environment separation, migrations, CI, staging deployment, smoke tests, rollback and the production-approval gate for OwenTech HR Intelligence. Use when touching CI, migrations, deployment config, environment variables or release steps.
---

# Deployment and release

## When to use

CI workflows, migration rollout, Render/Vercel config, env var changes, staging deploys, release notes, rollback docs.

## Files to inspect

- Technical spec §15 (env vars), §17 (CI/CD), §18 (readiness)
- ADR-002, ADR-011
- `.github/workflows/`, `database/migrations/`, `docs/deployment-runbook.md`

## Environments

| Env        | Database                                              | Data                    | Who deploys             |
| ---------- | ----------------------------------------------------- | ----------------------- | ----------------------- |
| local      | dev Supabase project                                  | synthetic               | developer               |
| staging    | staging Supabase project (may equal dev during M1–M9) | synthetic               | `/deploy-staging`       |
| production | separate Supabase project                             | real (after legal gate) | **Owen only, manually** |

## Rules

- Production deploys, production migrations, secret changes and data deletion require Owen's explicit approval in the conversation — every time.
- Migrations are forward-only, reviewed separately, and never include `drop`/destructive changes without a written plan and Owen's approval.
- Never run `db reset`, `supabase db reset`, `drizzle-kit drop` or similar against anything but a disposable database.
- New env vars: add to `.env.example` (placeholder only) and the deployment runbook; server secrets never `VITE_`.
- CI must run format check, lint, typecheck, unit, integration, tenant-isolation tests; AI evals on prompt/retrieval changes.

## Release checklist

- [ ] Clean git tree on a reviewed branch
- [ ] CI green
- [ ] Migration plan written (order, lock risk, rollback)
- [ ] Required env vars present in target (names only — never print values)
- [ ] Deploy to staging → smoke tests → incident simulation
- [ ] Rollback steps confirmed in `docs/deployment-runbook.md`

## Completion criteria

Checklist ticked with evidence; production untouched unless Owen approved.
