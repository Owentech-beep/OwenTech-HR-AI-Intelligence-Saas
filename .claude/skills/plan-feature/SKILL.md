---
name: plan-feature
description: Plan a feature for OwenTech HR Intelligence — read PRD/spec, inspect the repo, produce an implementation plan with tests. No code edits.
argument-hint: <feature description>
disable-model-invocation: true
---

# /plan-feature

**Input:** `$ARGUMENTS` — the feature or change to plan.

Follow the `saas-product-planning` skill, then add technical detail using `multi-tenant-security`, `api-development` and (if AI-related) `ai-rag-engineering` / `hr-ai-safety-popia`.

## Steps

1. Read the relevant PRD/spec sections and `docs/implementation-roadmap.md`.
2. Inspect the code that will change (read-only).
3. Produce the plan.

## Output format

```
## Scope verdict: in milestone Mx | out of scope (reason)
## User stories
## Acceptance criteria
## Data model / migrations
## API changes
## UI changes
## Work split (agent → folders)
## Tests to add
## Risks
## Questions for Owen
```

## Stop condition

Stop after presenting the plan. **Do not edit files.** High-risk changes (auth, tenancy, RLS, migrations, billing, AI prompts) require Owen's approval before `/implement-feature`.
