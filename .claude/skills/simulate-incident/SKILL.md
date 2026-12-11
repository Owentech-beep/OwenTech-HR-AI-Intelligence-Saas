---
name: simulate-incident
description: Trigger controlled test incidents (DB, AI provider, n8n, email failures) in local or staging and verify alerting, retries and dead-letter behaviour. Never production.
argument-hint: <local|staging> [db|provider|n8n|email|all]
disable-model-invocation: true
---

# /simulate-incident

**Input:** `$ARGUMENTS` — environment (`local` default, or `staging`) and scenario (default `all`).

Follow the `incident-alerts-n8n` skill.

## Steps

1. Refuse production targets.
2. Use the simulation entry point (from M8: `npm run simulate:incident -- --env <env> --scenario <s>`). If it doesn't exist yet, say so and stop.
3. For each scenario verify:
   - `system_incidents` row created/updated with correct fingerprint and severity;
   - `notification_outbox` row with **sanitised** payload (no chat/doc text, tokens, stack traces);
   - delivery: `sent` (email received in the test inbox) or retry schedule then `dead_letter` when the webhook is deliberately broken;
   - dedupe: repeating the scenario bumps `occurrence_count` without duplicate emails.
4. Mark test incidents resolved with an audit note.

## Output format

Table: scenario | incident id | outbox status | attempts | email received? | sanitiser check | pass/fail.

## Stop condition

Stop after the report. Never point the simulation at production.
