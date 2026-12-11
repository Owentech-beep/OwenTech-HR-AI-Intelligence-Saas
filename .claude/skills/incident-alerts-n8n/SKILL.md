---
name: incident-alerts-n8n
description: Durable incident records, notification outbox, sanitised payloads, HMAC-signed n8n webhook, email delivery, retries, dead-letter and failure simulation for OwenTech HR Intelligence internal alerts. Use when working on incidents, the notifier worker, n8n workflows or alert emails.
---

# Incident alerts via n8n

## When to use

`system_incidents`, `notification_outbox`, notifier worker, `n8n/` workflows, alert email format, failure simulation.

## Files to inspect

- Technical spec §10 (design), §13 (jobs); ADR-007, ADR-008
- `docs/threat-model.md` T11, T12
- `apps/api/src/incidents/`, `apps/api/src/worker/notifier*`, `n8n/`

## Workflow

1. Detect alertable event (spec §10.2) — not ordinary 404s/validation errors/single retries.
2. Upsert `system_incidents` by stable fingerprint (service + event_type + normalised error code); bump `occurrence_count`, `last_seen_at`.
3. In the **same transaction**, insert `notification_outbox` row with a payload built by the **allowlist sanitiser**: incident id, fingerprint, severity, service, environment, timestamps, occurrence count, correlation id, safe summary, optional company id, dashboard link.
4. Notifier claims rows with `FOR UPDATE SKIP LOCKED`; POSTs with headers `X-OwenTech-Timestamp` and `X-OwenTech-Signature` = HMAC-SHA256(secret, timestamp + "." + body).
5. Success → `sent`/incident `notified`. Failure → backoff (bounded exponential), `retrying`; after max attempts → `dead_letter`, visible in ops dashboard.
6. n8n workflow: verify signature + timestamp window (e.g. 5 min), dedupe, format subject `[OwenTech HR Intelligence][SEVERITY][env] <service> incident <short-id>`, send to `OWENTECH_ALERT_EMAIL`.
7. Export workflow JSON to `n8n/workflows/` **without credentials**; document setup in `n8n/README.md`.

## Never include in payloads

Chat text, document contents, request bodies, passwords, tokens, API keys, raw stack traces.

## Required tests

Sanitiser (fixtures containing chat/doc/token/stack trace must be stripped), fingerprint dedupe, retry/backoff schedule, dead-letter transition, signature generation/verification, duplicate-send protection.

## Completion criteria

Tests pass; `/simulate-incident` in staging produces an email or a visible dead-letter row.
