---
name: run-checks
description: Run format, lint, typecheck, unit, integration and relevant E2E/AI-eval checks for OwenTech HR Intelligence and report results accurately.
argument-hint: [all | unit | integration | e2e | evals]
---

# /run-checks

**Input:** `$ARGUMENTS` — optional scope; default runs format, lint, typecheck and unit tests, plus integration/isolation tests when DB code changed.

Standards: `testing-and-quality` skill.

## Steps

1. If `package.json` has no scripts yet (pre-M1), say so and stop.
2. Run, in order, stopping to report at the first category failure:
   - `npm run format:check`
   - `npm run lint`
   - `npm run typecheck`
   - `npm test`
   - `npm run test:integration` (if DB/API code changed or scope=integration/all)
   - `npm run test:e2e` (scope=e2e/all)
   - `npm run eval` (scope=evals, or prompt/retrieval/routing changed — warn it may cost API credits)
3. For failures, show the relevant error lines and a likely cause.

## Output format

| Check | Command | Result |
followed by failure details.

## Stop condition

Stop after reporting. Do not "fix" by skipping, deleting or weakening tests. Never report a check as passed unless it ran and exited 0.
