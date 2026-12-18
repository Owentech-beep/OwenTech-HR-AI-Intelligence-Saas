# Incident runbook

Status: **first version, M10 step 7 (2026-12-18), written for staging.** Before production it gets the
production URLs, the paid worker, Resend and the POPIA breach-notice steps from the contract review
(`docs/decisions-for-owen.md` D). Deploy, roll back and restore are in `docs/deployment-runbook.md`.

## 1. How you hear about a problem

| Signal                                                    | From                                        | Means                                                                   |
| --------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| Email "monitor is DOWN"                                   | UptimeRobot, every 5 min on `/health/ready` | The API is down, or it can't reach the database                         |
| Email `[OwenTech HR Intelligence][<SEVERITY>][staging] …` | n8n, from the app's incident outbox (M8)    | Something failed often enough to pass its threshold (§3)                |
| Red row on the Platform page                              | the app (`/platform`, platform admins only) | An alert that n8n never accepted ("not delivered"), or an open incident |
| A customer tells you                                      | email or phone                              | Check §2 first; it may be one of the above                              |

Alert emails never contain chat text, document text, names, emails or tokens (M8 allowlist, tested). Don't
forward them outside OwenTech anyway.

## 2. First five minutes

1. **Is the API up?** `curl https://owentech-hr-api-staging.onrender.com/api/v1/health/ready`
   - `200` (`"status":"ready"`): the API and database are fine; go to §3 with the alert's event type.
   - No answer for ~1 minute, then OK: the free instance was asleep. Not an incident (the monitor keeps it awake).
   - `503`: the API is up but can't reach the database: §4.2.
   - Nothing at all: §4.1.
2. **What changed?** Render → service → **Events** (last deploy, restarts) and **Logs** (structured JSON;
   search the `requestId` from the alert or a customer's error message).
3. **Is it everyone or one company?** The alert says `per company` for usage alerts; the Platform page shows
   the company for those. Every other alert is service-wide.
4. **Write down the time you started.** It goes in the resolve note (§5).

## 3. What each alert means and what to do

Thresholds come from `incident_event_types` (migration 0017). One incident collects every repeat; you get one
email, then at most one reminder an hour while it keeps happening.

| Event type                  | Severity | Fires when                                            | Do this                                                                                                                                                                                      |
| --------------------------- | -------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.unhandled_error`       | error    | 5 HTTP 500s in 5 min                                  | Render Logs, filter `"level":50`; find the route and `requestId`. If a deploy just went out, roll back (deployment runbook §4), then fix on a branch.                                        |
| `ai.chat_provider_failed`   | error    | 5 Claude failures in 10 min                           | status.anthropic.com; Anthropic console → usage and billing (no credit = every call fails). Employees get an error instead of an answer and can still raise HR requests. Nothing to restart. |
| `ai.embedding_job_dead`     | warning  | 1 embedding job out of retries                        | Usually Voyage rate limits (free key: about 3 requests a minute). The document shows "Needs attention"; the admin can upload it again once the limit has passed.                             |
| `knowledge.ingest_failed`   | warning  | 3 failed documents in 30 min                          | Check the Documents page for the reason (unreadable PDF, ID number found, too many pages). Only a code bug needs you; a bad file needs the customer.                                         |
| `storage.unavailable`       | error    | 3 storage failures in 10 min                          | status.supabase.com; Supabase → Storage. Uploads and downloads fail until it recovers; chat still works.                                                                                     |
| `email.delivery_dead`       | warning  | 1 email out of retries                                | Resend dashboard (once set up). Until then, emails are skipped on staging by design and this shouldn't fire.                                                                                 |
| `usage.cost_guardrail`      | warning  | a company's AI cost > 20% of fee                      | Not an outage. Look at the company's Usage page; talk to them about their plan if it continues.                                                                                              |
| `usage.allowance_exhausted` | info     | a company used 100% of allowance                      | Not an outage. Their assistant now refuses until next month or an upgrade; contact them.                                                                                                     |
| `security.tenant_mismatch`  | critical | 10 requests in 10 min for a company the user isn't in | Treat as a possible attack: §4.3.                                                                                                                                                            |
| `alerts.simulation`         | warning  | someone ran the incident test                         | No action. Resolve it with the note "simulation".                                                                                                                                            |

## 4. Bigger problems

### 4.1 The API is down

1. Render → `owentech-hr-api-staging` → **Events**. A failed deploy shows the reason; the start-up checks refuse to
   run with a wrong database login or missing alert settings, and say so in the **Logs**.
2. A bad deploy: roll back (deployment runbook §4).
3. Render itself: status.render.com. Nothing to do but wait; the monitor emails you when it's back.

### 4.2 The API can't reach the database

1. Supabase dashboard → staging project. **Paused** (free projects pause after a week idle): **Restore project**
   (deployment runbook §6). The uptime monitor's `/health/ready` checks keep it active, so this should be rare.
2. status.supabase.com for an outage.
3. A changed password: Render → API → Environment → `DATABASE_URL` must be the `app_api_login` transaction-pooler
   string. Saving it redeploys the API at once.

### 4.3 Possible attack or data leak (`security.tenant_mismatch`, or anything that looks like one)

1. Don't delete anything: logs and the audit trail are the evidence.
2. Render Logs: search the incident's time window for `403` and the `requestId`s; note the user id (never the
   person's details) and the company they tried to reach.
3. If one account is doing it: Supabase → Authentication → that user → **Ban user**. Each company's data is isolated by row-level security, so a mismatch means the request was
   refused, not that data leaked; confirm in the logs that every one got a 403.
4. If anything **was** exposed, that's a POPIA security compromise: the responsible party (the customer company)
   must be told without undue delay so they can notify the Information Regulator and the people affected. Before
   the first customer, write the exact steps and contact list with the contract review. Until then: stop and call
   Owen.

### 4.4 Alerts aren't arriving

1. Platform page → incidents: alerts in red are **not delivered**. The notifier retries for about 4 hours, then
   dead-letters.
2. n8n Cloud: is the workflow **active**, and is the trial or plan still running? Its executions list shows each
   call and whether the signature check passed.
3. Fix n8n, then press **Send again** on the Platform page for each red alert.
4. Test the whole chain: GitHub → Actions → **Simulate incident (staging)** → Run workflow. It reports `sent`
   when n8n accepted the alert; then check the email arrived.

## 5. Closing an incident

1. Fix the cause (or confirm it was outside our control and is over).
2. Platform page → the incident → **Resolve** with a note: what happened, when it started and ended, what you did.
   The note is required and audited. If it happens again afterwards, it starts a new incident (and a new email).
3. For anything that affected a customer or took more than an hour: add a dated entry to §6 below (what, impact,
   fix, follow-up).

## 6. Log: drills and real incidents

- **Alert chain (M10 step 6, 2026-12-18):** "Simulate incident (staging)" (Actions run 50305465935) recorded a
  `provider` simulation; staging's worker delivered it to n8n on the first attempt (`sent`, allowlist check
  passed).
- **Rollback (M10 step 6, 2026-12-18):** a bad deploy can be undone in about a minute and a half (deployment
  runbook §4).
