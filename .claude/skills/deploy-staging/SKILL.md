---
name: deploy-staging
description: Verify readiness and deploy OwenTech HR Intelligence to STAGING only. Never production.
argument-hint: [branch]
disable-model-invocation: true
---

# /deploy-staging

**Input:** `$ARGUMENTS` — branch to deploy (default current).

Follow the `deployment-and-release` skill.

## Steps

1. Refuse if the target looks like production (env name, project ref or URL containing `prod`) — stop and tell Owen.
2. Verify: clean git tree, branch pushed, CI green.
3. Run `/run-checks` (all except evals).
4. Migration plan: list pending migrations, flag anything destructive → stop for Owen's approval.
5. Verify required env var **names** exist in the staging service (never print values).
6. Trigger the staging deploy (documented method in `docs/deployment-runbook.md`; if not documented yet, stop and say so).
7. Smoke test: `/api/v1/health/live`, `/health/ready`, sign-in page loads.
8. Optionally run `/simulate-incident staging`.

## Output format

Checklist with ✅/❌ per step, deployed commit SHA, URLs, smoke test results, rollback command.

## Stop condition

Stop at the first ❌. There is no production path in this command.
