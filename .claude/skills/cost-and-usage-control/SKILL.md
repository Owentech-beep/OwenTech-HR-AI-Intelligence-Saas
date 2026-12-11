---
name: cost-and-usage-control
description: Token metering, provider cost calculation, weighted standard AI units, plan quotas and entitlements, 80%/100% warnings, per-tenant cost reports and margin guardrails for OwenTech HR Intelligence. Use when touching AI calls, usage_events, plan_catalog, quotas, rate limits or cost reporting.
---

# Cost and usage control

## When to use

Any code that calls a paid provider, records usage, enforces plan limits, or reports costs.

## Files to inspect

- Technical spec §9; PRD §5.8, §10
- Cost model Part B2 (rates and units), Part F (monthly review)
- ADR-009; `apps/api/src/usage/`, `plan_catalog` migration

## Key definitions

- **Standard unit** ≈ cost of 5,000 input + 1,000 output tokens at the blended model mix. Units consumed = actual provider cost ÷ versioned unit rate (stored with the event).
- Plan allowances (hypothesis, DB-driven): Essential 1,000 · Professional 3,000 · Business 7,500 units/month.
- Guardrail: direct AI cost ≈ ≤20% of subscription revenue for normal usage.

## Workflow

1. Before a paid call: check entitlement + remaining units + rate limits. At 100% → block unless paid block/upgrade active.
2. After the call: record `usage_events` (provider, model, input/output tokens, latency, cost USD + ZAR as decimals, units, idempotency key). Meter only calls that reached the provider.
3. Prices per model and FX rate come from config/DB, versioned — never hard-coded in business logic.
4. Emit 80% and 100% notifications to company admins (once per period).
5. Spike/guardrail breach → create incident (see `incident-alerts-n8n`).
6. Reports aggregate from `usage_events` (source of truth); `usage_periods` is only a cache.

## Constraints

- Money as `numeric`/decimal, never float.
- Never silently allow unlimited usage.
- Keep Claude Code (developer) costs separate from runtime API costs.

## Required tests

Unit conversion maths, quota boundary (99%/100%/101%), idempotent retry doesn't double-meter, blocked call doesn't reach provider, warnings fire once.

## Completion criteria

Tests pass; a tenant at its limit cannot trigger billable calls.
