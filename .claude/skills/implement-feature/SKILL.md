---
name: implement-feature
description: Implement one approved vertical slice of OwenTech HR Intelligence with tests and docs.
argument-hint: <approved feature / milestone item>
disable-model-invocation: true
---

# /implement-feature

**Input:** `$ARGUMENTS` — an approved plan item (from `/plan-feature` or the roadmap).

## Preconditions

- The plan exists and, for high-risk areas, Owen approved it. If not, run `/plan-feature` first and stop.
- Work on a feature branch (`feat/<short-name>`), never directly on `main`.

## Steps

1. Re-read the plan and the relevant core skills (`multi-tenant-security`, `api-development`, `ai-rag-engineering`, `testing-and-quality`, …).
2. If the slice spans folders owned by different agents, delegate in parallel (max 4) with explicit, non-overlapping file ownership; otherwise implement directly.
3. Implement: shared schemas → migration/repository → service → route → UI.
4. Add tests listed in the plan.
5. Update docs (API docs, ADR if a decision changed, roadmap checkbox).
6. Run `/run-checks`.

## Output format

```
## Implemented
## Files changed
## Tests added
## Check results (commands + real outcome)
## Assumptions / follow-ups
```

## Stop condition

Stop when checks pass and the summary is presented, or when blocked — report the blocker instead of working around security rules. Do not commit or push unless Owen asks.
