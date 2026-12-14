# M8 plan: incident outbox and n8n alerts

Status: **approved by Owen (2026-12-14), all seven recommendations accepted.** Branch `feat/m8-incident-alerts` (started from
`feat/m7-plans-usage`, because the Platform page and health panel come from M7).

Sources: `docs/implementation-roadmap.md` M8; Technical Spec §5 (`system_incidents`, `notification_outbox`), §10
(n8n incident alert design), §13 (jobs), §14 (observability); ADR-007 (Postgres outbox), ADR-008 (n8n is internal
alerting only); threat model T11 (PII in alerts), T12 (spoofed webhook / replay); skills `incident-alerts-n8n`,
`simulate-incident`.

## Scope verdict: in milestone M8

Internal alerts for OwenTech only. Customers never see or configure n8n (spec §10.4). No customer workflow
automation (that is Phase 2+).

## 1. Request in one sentence

When something serious goes wrong (the AI provider keeps failing, documents keep failing, emails can't be sent, a
company's AI cost runs away, someone probes another company's data), OwenTech gets one clear, safe email, with
no customer data in it, and can see and close the incident on the Platform page.

## 2. What exists and what is missing

| Exists                                                                                               | Missing                                                     |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Jobs table with retries, backoff and dead-letter (M3), worker process                                | `system_incidents`, `notification_outbox`                   |
| Structured logs with redaction (M1)                                                                  | Anything that turns repeated errors into an alert           |
| Platform page with a job health panel (M7)                                                           | Incidents list, resolve, "send again", alert delivery stats |
| `.env.example` names `N8N_INCIDENT_WEBHOOK_URL`, `N8N_WEBHOOK_SHARED_SECRET`, `OWENTECH_ALERT_EMAIL` | Notifier, HMAC signing, n8n workflow, `n8n/README.md`       |
| `/simulate-incident` skill (expects `npm run simulate:incident`)                                     | The simulation script                                       |

## 3. User stories

1. As OwenTech, when the Claude API fails repeatedly, I get one email within a minute or two, not one per failed
   question.
2. As OwenTech, the email tells me what broke, where, how often and since when, with a link to the Platform page,
   and never contains chat text, document text, names, emails, tokens or stack traces.
3. As OwenTech, if n8n is down, nothing is lost: alerts wait and retry, and after the retry limit they show as
   "not delivered" on the Platform page, where I can send them again.
4. As OwenTech, I can mark an incident resolved with a short note, and that is audited.
5. As OwenTech, I can run `npm run simulate:incident` locally or in staging (never production) to prove the whole
   chain works.

## 4. How it works (plain language)

1. **Something goes wrong**, for example Claude returns an error. The code calls one database function,
   `app.record_incident('ai.chat_provider_failed', …)`.
2. **The database counts it.** Each kind of problem has a fixed **fingerprint** (service + event type + error
   code), so 50 identical failures make **one incident** with `occurrence_count = 50`, not 50 incidents.
3. **The database decides if it's worth an alert.** Each event type has a threshold, e.g. "5 in 10 minutes". A
   single blip is counted but doesn't email anyone.
4. **In the same transaction**, it writes an **outbox** row with a safe payload. "Same transaction" means the
   incident and its alert are saved together or not at all.
5. **The notifier** (a new loop in the existing worker process) picks up the outbox row and POSTs it to the
   private n8n webhook, **signed** with a shared secret (HMAC). n8n checks the signature and the time, so nobody
   else can fake an alert or replay an old one.
6. **n8n emails OwenTech** (`OWENTECH_ALERT_EMAIL`) with the subject
   `[OwenTech HR Intelligence][ERROR][staging] ai incident 3f2a9c1b`.
7. **If n8n doesn't answer**, the notifier retries after 1, 2, 4, 8, 16, 32 minutes… (8 tries, about 4 hours).
   Then the alert is **dead-lettered**: it shows on the Platform page in red, with a "Send again" button.
8. **While the problem continues**, at most one follow-up email per hour ("still happening: 230 occurrences").
   After you resolve an incident, a new occurrence reopens it and alerts again.

**Why the text can't leak customer data:** callers don't write the summary. Each event type's summary text,
severity and threshold live in a fixed catalogue table. Callers can pass only the event type, an optional short
code (`^[a-z0-9_.]{1,64}$`, e.g. `http_529`), a request id and (only where needed) a company id. The notifier
re-checks the payload against a strict allowlist before sending (belt and braces).

## 5. Alert catalogue (first version)

| Event type                  | Service  | Severity | Alert when              | Where it's detected                                                  |
| --------------------------- | -------- | -------- | ----------------------- | -------------------------------------------------------------------- |
| `api.unhandled_error`       | api      | error    | 5 in 5 min              | Error handler, every 500 (code = error class / SQLSTATE)             |
| `ai.chat_provider_failed`   | ai       | error    | 5 in 10 min             | Assistant: Claude 5xx / 429 / timeout                                |
| `ai.embedding_job_dead`     | worker   | warning  | 1                       | Worker: embed/ingest job dead-lettered after its retries             |
| `knowledge.ingest_failed`   | worker   | warning  | 3 in 30 min             | Worker: documents failing (any company)                              |
| `storage.unavailable`       | api      | error    | 3 in 10 min             | Upload/download signing failures                                     |
| `email.delivery_dead`       | worker   | warning  | 1                       | Worker: `notify.email` job dead-lettered                             |
| `usage.cost_guardrail`      | usage    | warning  | 1 per company per month | M7: company's AI cost passes 20% of its monthly fee                  |
| `usage.allowance_exhausted` | usage    | info     | 1 per company per month | M7: a company hits 100% (sales follow-up, not an outage)             |
| `security.tenant_mismatch`  | security | critical | 10 in 10 min            | Tenant middleware: repeated requests for a company the user isn't in |
| `alerts.simulation`         | ops      | (chosen) | 1                       | `npm run simulate:incident` only                                     |

Not alerted (spec §10.2): ordinary 404s, validation errors, single retries, Voyage 429s on their own (your free
Voyage tier returns these often; only a dead-lettered job alerts).

**Can't be detected from inside the app:** "the API is down" or "the database is unreachable" (the app can't
write an incident to a database it can't reach). These need an outside uptime check, planned for M10 (Render
health checks or a free uptime monitor). The app still logs them as `fatal`.

## 6. Data model and migrations (need your approval)

Migration `0017_incidents.sql`, policy `0007_m8_incident_grants_and_rls.sql`. Additive only.

- `incident_event_types` (catalogue): `event_type` PK, `service`, `severity`, `safe_summary`, `threshold`,
  `window_seconds`, `renotify_seconds` (3600), `per_company` (bool). Seeded with §5.
- `system_incidents` (spec §5): `id`, `company_id` (nullable), `fingerprint`, `severity`, `service`,
  `event_type`, `detail_code`, `safe_summary`, `correlation_id`, `status` (`new`, `notifying`, `notified`,
  `retrying`, `dead_letter`, `resolved`), `occurrence_count`, `window_started_at`, `window_count`,
  `last_notified_at`, `first_seen_at`, `last_seen_at`, `resolved_at`, `resolved_by`, `created_at`, `updated_at`.
  One open incident per fingerprint (partial unique index where status ≠ resolved).
- `notification_outbox` (spec §5): `id`, `incident_id`, `destination` (`n8n_incident_webhook`), `payload_json`,
  `attempt_count`, `max_attempts` (8), `next_attempt_at`, `locked_until`, `last_error_safe` (`^[a-z0-9_]{1,64}$`),
  `status` (`pending`, `sent`, `failed`, `dead_letter`), `sent_at`, `created_at`, `updated_at`.
- Functions (security definer, `search_path = ''`):
  - `app.record_incident(event_type, detail_code, correlation_id, company_id)`: API and worker. Validates input,
    upserts by fingerprint, counts the window, enqueues the outbox row in the same transaction. Never raises for
    an unknown event type in production code paths (tests check it does reject).
  - `app.claim_outbox(worker_id, lease_seconds)`, `app.finish_outbox(id, ok, error_code)`: worker only
    (`FOR UPDATE SKIP LOCKED`, lease, backoff, dead-letter, incident status follows).
  - `app.platform_list_incidents(status)`, `app.platform_resolve_incident(id, note, request_id)`,
    `app.platform_retry_outbox(incident_id, request_id)`: platform admins only, audited
    (`incident.resolved`, `incident.alert_retried`).
  - `app.platform_health()` gains outbox counts (pending, retrying, dead-letter, oldest pending age).
- No grants on the tables themselves: everything goes through the functions. RLS forced; no tenant can read
  incidents (they are OwenTech's).

## 7. API changes

- `GET /platform/incidents?status=open|resolved|all` (platform admin): incidents with delivery state.
- `POST /platform/incidents/:id/resolve` `{ note }` (≤ 300 chars, plain text, ID numbers rejected) → `204`.
- `POST /platform/incidents/:id/retry-alert` → `204` (requeues a dead-lettered alert).
- `GET /platform/health` gains `alerts: { configured, pending, retrying, deadLetter, oldestPendingSeconds }`.
- Error handler, assistant, storage, worker and tenant middleware call `recordIncident` (fire-and-forget: a
  failure to record is logged and never breaks the request).

## 8. Notifier and n8n

- New loop in the worker process: polls every 5 s, sends one alert at a time, 10 s timeout.
- Request: `POST N8N_INCIDENT_WEBHOOK_URL` with headers `X-OwenTech-Timestamp` (Unix seconds),
  `X-OwenTech-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + body)>`,
  `X-OwenTech-Delivery: <outbox id>`. 2xx = sent; anything else = retry.
- Config checks: in staging/production the URL must be `https://` and the secret at least 32 characters, or the
  worker refuses to start. Without them in development, alerts simply wait (nothing is lost) and the Platform page
  says "Alerts aren't set up".
- `npm run n8n:mock`: a small local receiver that verifies the signature and prints the safe payload, so you can
  test without installing n8n.
- `n8n/workflows/incident-alert.json` (no credentials): Webhook (raw body, respond via "Respond to Webhook") →
  Crypto (HMAC SHA256, hex) → check signature and a 5-minute time window → Remove Duplicates (delivery id, "Value
  Is New") → Send email → respond 200 (or 401 on a bad signature). n8n docs checked 2026-12-14 confirm the raw body
  option, the HMAC action and the duplicate check. **To verify while building:** exactly how the raw body reaches
  the Crypto node, using a real local n8n (`npx n8n`).
- `n8n/README.md`: install, import, set the two secrets in n8n's credentials, test with the simulator.

## 9. UI changes (Fernly look, Platform page only)

- **Incidents card**: severity chip (icon + word, not colour alone), service, summary, occurrences, first/last
  seen, alert status ("Emailed", "Retrying", "Not delivered"); **Resolve** (note required) and **Send again**.
- **Health card**: adds alert delivery counts and an "Alerts aren't set up" notice when the webhook isn't
  configured. Replaces the M7 line "Incidents and alert delivery arrive in M8".

## 10. Work split

Lead (main session) does all of it, in order: migration and policy → record/notifier/sanitiser → hooks in
existing code → routes → Platform UI → n8n JSON and README → simulator. No subagents unless you ask.

## 11. Tests to add

- **Sanitiser:** fixtures with chat text, document text, emails, SA ID numbers, JWTs, `sk-ant-` keys and stack
  traces in every field; the payload that goes out contains only allowlisted fields and none of that text.
- **Signature:** sign/verify round trip; wrong secret, changed body, old timestamp (> 5 min) and future timestamp
  all fail; constant-time compare.
- **Dedupe and thresholds** (dev DB, rolled back): 50 failures → one incident, count 50; below threshold → no
  outbox row; crossing it → exactly one; within the hour → no second; after an hour → one follow-up; resolved then
  repeated → reopens and alerts.
- **Retry and dead-letter:** backoff schedule; 8 failures → `dead_letter` and incident `dead_letter`; retry →
  pending again; two workers never send the same row (SKIP LOCKED).
- **Access:** tenants (any role) can't read incidents or call platform functions; `record_incident` rejects
  unknown event types and free-text detail codes; platform routes 403 for non-admins.
- **Hooks:** a 500 records `api.unhandled_error`; a 404 or 400 doesn't; a recording failure never changes the
  response.
- **Simulator:** refuses `NODE_ENV=production` and any `--env production`.

## 12. Risks

- **Alert noise.** Thresholds are first guesses; they live in the catalogue table so you can tune them without a
  deploy.
- **Raw-body signing in n8n** is the fiddliest part; the mock receiver lets us finish the app side even if n8n
  needs adjusting.
- **Recording on hot paths** adds one small database call only when something has already failed.
- **n8n hosting and email sender aren't chosen yet** (questions below). The app side can be finished and tested
  with the mock receiver either way.

## 13. Questions for Owen (my recommendation first)

1. **Thresholds and catalogue in §5:** accept as a starting point? (Recommended: yes, tune after staging.)
2. **Follow-up emails:** at most one per incident per hour while it continues? (Recommended: yes.)
3. **Where n8n runs:** for now, run it on your own computer (`npx n8n`, free) to test; choose hosting (n8n Cloud
   or self-hosted on Render) in M10 with staging. (Recommended.)
4. **How n8n sends the email:** through Resend (same provider as HR request emails; needs the Resend account
   you're setting up later), or Gmail SMTP from your Gmail for now? (Recommended: Gmail SMTP for local testing,
   Resend from staging.)
5. **Backup when n8n is down for hours:** also show dead-lettered alerts prominently on the Platform page only
   (Recommended), or additionally email you directly through Resend, skipping n8n?
6. **Security mismatch alerts as "critical":** yes. They may mean someone is probing other companies' data.
   (Recommended: yes.)
7. **Approve migration `0017_incidents.sql` and policy `0007` for the dev database?**

## 14. Changes during implementation

- **Retry timing:** 2, 4, 8, 16, 32, 64 and 128 minutes (8 attempts, about 4 hours). The plan text said "1, 2, 4…"
  minutes, which only adds up to about 2 hours.
- **n8n checks the signature over `JSON.stringify(body)`, not the raw body.**
  - The n8n docs don't say how the Webhook node hands over the raw body (checked 2026-12-14).
  - The notifier sends compact `JSON.stringify` output, which re-serialises byte for byte, so both sides sign
    the same text.
  - `apps/api/src/incidents/n8n-workflow.test.ts` runs the workflow's own Code node against alerts signed by
    the notifier.
- **Duplicate deliveries are skipped inside the Code node** (workflow static data, last 500 delivery ids), not
  with a Remove Duplicates node. That's one node instead of two, and no unverified node settings.
- **The resolve note is stored on the incident** (OwenTech only). The audit entry carries codes only.
- **Resolving cancels an alert that is still waiting**, so nobody is emailed about a closed problem. This adds a
  `cancelled` outbox status to the spec's list.
- **Usage alerts are raised in SQL:** 0017 redefines M7's `usage_record_crossings`. The month is the detail
  code, so there is one incident per company per month. An alerting failure there never undoes the usage
  warning.
- **Only unexpected errors count as `api.unhandled_error`.** A `503` the app chose to return (for example "the
  assistant is busy") is reported under its own event type, not twice.
- **The recorder is attached to every request in `app.ts`** (`req.incidents`), so the error handler and the
  tenant check can use it without changing every router.
- **`knowledge.ingest_failed` counts every failed document**, including bad files (3 in 30 minutes). If that
  proves noisy, raise its threshold in `incident_event_types`.
- **Simulation records synthetic `alerts.simulation` incidents** (one per scenario) instead of breaking real
  services. The real failure paths are covered by tests.
- **Checked by hand through real n8n on 2026-12-14** (`npx n8n` 2.50.11, Gmail SMTP):
  - **(A) Email arrives:** an alert went from the app through n8n to Owen's inbox on the first attempt.
  - **(B) No duplicate email:** a repeat raised the count to 2 and sent no second email.
  - **(C) Retries recover:** an alert that had been failing with 404s was delivered on its 5th attempt, once
    the workflow was fixed.
  - **(D) Resolve:** resolving with a note worked.
- **Webhook address fix:** n8n gives an imported webhook a new id and, if the path equalled the old id, replaces
  the path as well. The workflow file now uses a separate id, and the repo test checks the path stays
  `owentech-incident`.
