---
name: saas-product-planning
description: Turn a feature request for OwenTech HR Intelligence into user stories, acceptance criteria, edge cases and scope boundaries checked against the PRD and roadmap. Use before planning or implementing any feature or change in scope.
---

# SaaS product planning

## When to use

Any new feature, change request or "can we add…" question, before code is written.

## Files to inspect

- `docs/spec/OwenTech_HR_Assistant_PRD.md` (§5 MVP scope, §6 roadmap, §7 non-goals, §8 AI boundaries)
- `docs/spec/OwenTech_HR_Assistant_Technical_Spec.md` (§5 data model, §7 API)
- `docs/implementation-roadmap.md` — which milestone is current
- `docs/decisions-for-owen.md` — unresolved decisions that may block the work

## Workflow

1. Restate the request in one sentence and identify the affected roles (platform owner, company admin, HR manager, line manager, employee).
2. Check scope: is it in the current milestone? A Phase 2+ module? A PRD §7 non-goal? If out of scope, say so and stop.
3. Write user stories: "As a <role>, I want <capability> so that <outcome>."
4. Write testable acceptance criteria (Given/When/Then), including:
   - tenant isolation (Company A cannot see Company B),
   - role restrictions,
   - plan entitlement / usage limit behaviour,
   - audit events for consequential actions,
   - error and empty states.
5. List edge cases and HR-safety concerns (see `hr-ai-safety-popia`).
6. List data model / API changes and which agent owns each folder.
7. List the tests that will prove it (see `testing-and-quality`).
8. List open questions for Owen. Do not invent answers.

## Safety constraints

- Never schedule AI decision-making on employment matters.
- Never add sensitive data fields (ID, bank, medical, biometric, disciplinary).
- Do not commit to prices/SLAs — those are Owen's decisions.

## Completion criteria

A plan with stories, acceptance criteria, edge cases, data/API changes, owner split, tests and open questions — and an explicit in/out-of-scope verdict.
