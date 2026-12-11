---
name: testing-and-quality
description: Unit, integration, tenant-isolation, security, E2E, accessibility and AI-evaluation testing standards for OwenTech HR Intelligence. Use when writing tests, deciding what tests a change needs, or before declaring any task complete.
---

# Testing and quality

## When to use

Every implementation task. A task is not complete without tests that were actually run.

## Test layout

- Unit: next to code (`*.test.ts`) — Vitest.
- API integration: `apps/api/test/` — Vitest + Supertest; DB tests against the **dev Supabase project with synthetic data**, cleaning up after themselves.
- `tests/tenant-isolation/` — Company A vs B for every resource family.
- `tests/ai-evals/` — versioned eval set (spec §8.5), scored report.
- `tests/e2e/` — Playwright journeys (spec §16).

## What each change needs

| Change                       | Minimum tests                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| Pure logic                   | Unit tests incl. edge cases                                                              |
| Endpoint                     | Supertest: 200/400/401/403/404 + idempotency/rate limit if relevant                      |
| Table / query                | Integration + cross-tenant isolation                                                     |
| Prompt / retrieval / routing | AI eval run with scores                                                                  |
| UI screen                    | Component test for states (loading/empty/error); a11y labels; E2E if it's a core journey |
| Incident / outbox            | State-transition + sanitiser tests                                                       |

## Rules

- Use synthetic data only — never real employee data or production.
- No network calls to paid AI providers in unit tests; use provider fakes. Evals may call real providers when explicitly run.
- Don't weaken or delete a failing test to make it pass; fix the code or explain.
- Report the exact commands run and real results. Never claim a pass that wasn't observed.

## Completion criteria

Relevant tests exist, `npm run lint`, `npm run typecheck` and `npm test` pass (plus integration/eval/E2E where relevant), results reported verbatim in summary form.
