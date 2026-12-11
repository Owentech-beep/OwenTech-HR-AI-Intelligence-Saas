---
name: review-diff
description: Review the current Git diff of OwenTech HR Intelligence for correctness, regressions, security and missing tests without editing.
argument-hint: [base branch, default main]
---

# /review-diff

**Input:** `$ARGUMENTS` — base to compare against (default `main`). Includes uncommitted changes.

## Steps

1. `git status`, `git diff <base>...HEAD` and `git diff` (working tree).
2. For each changed file: correctness, edge cases, error handling, consistency with spec and ADRs.
3. Security pass using the `/security-audit` checklist (brief).
4. Test coverage: compare against the `testing-and-quality` table; list missing tests.
5. Scope creep: anything outside the current milestone or touching Phase 2+.

## Output format

```
## Summary (1–3 lines)
## Must fix
## Should fix
## Missing tests
## Nits
```

Each item with `file:line`.

## Stop condition

Do not edit files unless Owen asks.
