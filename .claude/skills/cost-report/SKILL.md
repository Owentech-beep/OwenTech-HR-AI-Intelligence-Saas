---
name: cost-report
description: Summarise AI token usage and estimate per-company and platform monthly cost and contribution for OwenTech HR Intelligence from stored metering data.
argument-hint: [YYYY-MM, default current month]
---

# /cost-report

**Input:** `$ARGUMENTS` — billing period (default current month).

Follow the `cost-and-usage-control` skill and cost model Part F.

## Steps

1. If `usage_events` doesn't exist yet (pre-M5), say so and stop.
2. Query the **dev/staging** DB (read-only) — or use the `npm run report:cost` script once it exists. Never production unless Owen explicitly asks and provides read-only access.
3. Aggregate per company: plan, units used vs allowance (%), input/output tokens by model, AI cost USD/ZAR, embedding cost.
4. Platform totals: AI spend, shared infra estimate (from `docs/spec` cost model), contribution estimate.
5. Flag: tenants ≥80% allowance, AI cost >20% of their subscription, spikes vs previous period.

## Output format

Per-company table, platform summary, flags, and assumptions (FX rate, price table version used).

## Stop condition

Report only; label all figures as estimates. Never present it as accounting/profit figures.
