# API reference (M2)

The OwenTech HR Intelligence API as of milestone M2: authentication, company workspaces, members,
invitations and platform administration. Shared request/response schemas live in `packages/shared`
(`tenancy.ts`, `roles.ts`, `errors.ts`), so the web app and the API validate the same shapes.

## Conventions

| Item           | Rule                                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base path      | `/api/v1`                                                                                                                                                               |
| Authentication | `Authorization: Bearer <Supabase access token>` on every route except `/health/*`. Missing, expired or forged tokens → `401 UNAUTHENTICATED`.                           |
| Company        | Worked out on the server from the caller's own active memberships. A user in several companies picks one with `X-Company-Id`; it is checked, never trusted.             |
| Request bodies | JSON, max 100 kB. Schemas are strict: unknown fields → `400 VALIDATION_FAILED`.                                                                                         |
| Errors         | Always `{ "error": { "code", "message", "requestId" } }`. Codes are listed in `packages/shared/src/errors.ts`. Messages are safe to show; quote `requestId` to support. |
| IDs            | UUIDs. A malformed id in the path is treated as not found (`404`).                                                                                                      |
| Rate limits    | `429 RATE_LIMITED` with a `Retry-After` header. See [Rate limits](#rate-limits).                                                                                        |

Tenant routes additionally return `403 NO_ACTIVE_MEMBERSHIP`, `409 COMPANY_SELECTION_REQUIRED`,
`403 TENANT_MISMATCH` (any `company_id`/`companyId` in header, query or body that is not one of the caller's
companies, audited) and `403 COMPANY_SUSPENDED`.

## Endpoints

| Method & path                                    | Who                                 | Purpose                                     |
| ------------------------------------------------ | ----------------------------------- | ------------------------------------------- |
| `GET /health/live`, `GET /health/ready`          | anyone                              | Liveness / readiness                        |
| `GET /me`                                        | signed in                           | Profile, memberships, platform-admin flag   |
| `GET /company`                                   | any member                          | The selected company                        |
| `PATCH /company`                                 | company admin                       | Name, timezone, `hrManagersCanInvite`       |
| `GET /company/members`                           | company admin, HR manager           | Members of the selected company             |
| `PATCH /company/members/:membershipId`           | company admin                       | Change role or deactivate                   |
| `POST /company/invitations`                      | company admin, HR manager (limited) | Invite someone by email                     |
| `DELETE /company/invitations/:invitationId`      | company admin, HR manager (limited) | Withdraw a pending invitation               |
| `GET /invitations/:invitationId`                 | the invitee only                    | What the invitation is for and its state    |
| `POST /invitations/accept`                       | the invitee only                    | Join the company with the invitation's role |
| `GET /platform/companies`                        | OwenTech platform admin             | All companies (aggregate data only)         |
| `POST /platform/companies`                       | OwenTech platform admin             | Create a company and invite its first admin |
| `POST /platform/companies/:companyId/suspend`    | OwenTech platform admin             | Suspend (reason required)                   |
| `POST /platform/companies/:companyId/reactivate` | OwenTech platform admin             | Reactivate a suspended company              |

## Invitations

### Lifecycle

```
company admin / HR manager            invitee                                  database
──────────────────────────            ───────                                  ────────
POST /company/invitations ──────────► email from Supabase                      company_invitations: pending
                                      │ link → /auth/confirm?next=…&token_hash=…&type=invite
                                      ▼
                                      /auth/confirm   verifyOtp(token_hash) → signed in, email confirmed
                                      ▼
                                      /accept-invitation?invitationId=…
                                      GET  /invitations/:id   ──────────────► app.invitation_preview (read-only)
                                      POST /invitations/accept ─────────────► app.accept_invitation
                                      ▼                                       membership created (invited role)
                                      /me  ("Welcome to …")                   invitation: accepted, audit row
```

States: `pending` → `accepted` (once), or `pending` → `revoked` (withdrawn), or `pending` past `expiresAt`
(shown as `expired`). Re-inviting the same email while pending refreshes the same row (no duplicates); the
email is re-sent only after the cooldown (`INVITE_RESEND_COOLDOWN_MINUTES`, default 10). Invitations last
`INVITE_TTL_HOURS` (default 168 = 7 days).

### `POST /company/invitations`

Request: `{ "email": "lerato@acacia.example", "role": "hr_manager" }`

- `201` new invitation, `200` existing pending invitation refreshed: `Invitation` (`id, email, role, status, expiresAt, createdAt`).
- `403 FORBIDDEN` role not allowed: company admins may invite any company role; HR managers only
  `line_manager` and `employee`, and only while the company's `hrManagersCanInvite` is on. `platform_owner` is
  not a company role and can never be invited.
- `409 ALREADY_MEMBER` the email already belongs to an active member.
- `503 SERVICE_UNAVAILABLE` saved, but the email could not be sent (retry the same request).

### `DELETE /company/invitations/:invitationId`

`204` withdrawn. `409 CONFLICT` if it is no longer pending. HR managers may withdraw only invitations they
could have sent.

### `GET /invitations/:invitationId`

Read-only, identity level (no company selection; `X-Company-Id` is ignored). Only the invited person may see it.

```json
{
  "invitationId": "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11",
  "companyName": "Acacia Logistics",
  "role": "hr_manager",
  "status": "pending",
  "expiresAt": "2026-12-19T10:00:00.000Z",
  "acceptedByMe": false,
  "alreadyMember": false
}
```

| `status`      | Meaning                                                  |
| ------------- | -------------------------------------------------------- |
| `pending`     | Can be accepted                                          |
| `accepted`    | Already used (`acceptedByMe` says whether by the caller) |
| `revoked`     | Withdrawn by the company                                 |
| `expired`     | Past `expiresAt`                                         |
| `unavailable` | The company is suspended or cancelled                    |

Errors: `403 FORBIDDEN` the caller's confirmed email is not the invitation email (or is not confirmed yet);
`404 RESOURCE_NOT_FOUND` unknown id.

### `POST /invitations/accept`

Request: `{ "invitationId": "6f1c0d2e-8a8b-4c43-9a51-0d6a1b8f4e11" }`, and nothing else: any other field
(`role`, `companyId`, …) → `400 VALIDATION_FAILED`.

Response `200`: `{ "companyId": "…", "membershipId": "…", "outcome": "created" }`

| `outcome`          | Meaning                                                                       |
| ------------------ | ----------------------------------------------------------------------------- |
| `created`          | New membership with the invitation's role                                     |
| `reactivated`      | A deactivated membership was reactivated with the invitation's (new) role     |
| `already_member`   | Already an active member: the existing role is **not** changed                |
| `already_accepted` | The caller already accepted this invitation (safe to repeat; nothing changes) |

Errors: `403 FORBIDDEN` (email mismatch / unconfirmed), `404 RESOURCE_NOT_FOUND` (unknown, expired, revoked,
used by someone else, or company suspended/cancelled; the preview tells the invitee which).

### Security properties

- **Bound to a confirmed email.** `app.accept_invitation` and `app.invitation_preview` read the caller's email
  from Supabase's `auth.users` and require `email_confirmed_at`. The email claim in the access token is not
  trusted (security review M1, migration `0006`). Knowing an invitation id is therefore useless to anyone else.
- **Single use.** Acceptance locks the invitation row (`FOR UPDATE`), requires `status = 'pending'` and not
  expired, and marks it `accepted` in the same transaction. Repeating it as the same person is a no-op
  (`already_accepted`); everyone else gets `404`.
- **No role or company choice.** The request carries only the id. Company and role are copied from the
  invitation row; an existing active member's role is never changed by an invitation.
- **Company isolation.** The new membership is for the invitation's company only. All tenant routes still
  derive the company from memberships, and RLS keeps every query inside it.
- **Audited.** `invitation.created`, `invitation.resent`, `invitation.revoked` and `invitation.accepted`
  (with `invitationId`, `role`, `outcome`; no email addresses).
- **Rate limited.** Preview and accept share one budget per user; creation is limited per company.

### Web pages

| Route                               | What it does                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/auth/confirm?next=…`              | Landing page for every emailed link. Exchanges `token_hash` + `type` (`invite`, `email`) for a session once, then continues to `next`, which must be a same-site path (anything else → `/`).       |
| `/accept-invitation?invitationId=…` | Signed out: sign-in form that returns here. Signed in: shows company, role and expiry, then **Accept invitation**. Clear pages for expired, withdrawn, used, paused-company and wrong-email cases. |

After acceptance the company is selected and the person lands on their role's start page with a welcome
message. Role dashboards come after M2, so every role currently lands on `/me`
(`apps/web/src/lib/landing.ts` is the one place to change that).

## HR assistant (M5)

Plan: `docs/plans/m5-ai-assistant.md`. Schemas: `packages/shared/src/assistant.ts`. Every route needs the
`assistant.use` permission (all four company roles). Conversations are private to the person who started
them: another user's conversation id answers `404`, company admins included.

| Method & path                      | Purpose                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /assistant/status`            | `{ available }`: false until both `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY` are set          |
| `POST /conversations`              | Start a conversation (optional `question` becomes the title, first 80 characters)           |
| `GET /conversations`               | Own conversations, newest first, 20 per page (`status`, `cursor`)                           |
| `GET /conversations/:id`           | Messages with citations (title, version, section, page, ≤600-char snippet) and own feedback |
| `POST /conversations/:id/messages` | Ask: `{ content, clientMessageId }` → `{ conversation, userMessage, assistantMessage }`     |
| `PATCH /conversations/:id`         | `{ status: "active" \| "archived" }`                                                        |
| `POST /messages/:id/feedback`      | `{ rating, reason? }` on own assistant messages (no free text)                              |

How a question is answered:

- The question is searched in the company's active documents. Short follow-ups (under 6 words) are searched
  together with the previous question.
- No passage above the similarity threshold: the API stores an abstention and makes **no Claude call**.
- Otherwise Claude answers, using only the passages, in structured JSON. The fast model is the default; the
  quality model is used for passages from 2+ documents, weak evidence or long questions.
- Every `[S1]` marker and citation is checked against the passages actually sent. An invented or missing citation
  turns the answer into an abstention.
- Refusals and unusable output become abstentions too. They never show as errors.

Errors and limits:

- `409 CONVERSATION_BUSY`: an answer is already being prepared in that conversation.
- `503 SERVICE_UNAVAILABLE`: the assistant isn't configured, or Claude/Voyage is busy. The question is kept
  as `failed`; sending the same `clientMessageId` again retries it. A repeat of an answered id returns the
  stored answer without a new model call.
- Messages: 20 per user per 10 minutes, and 300 per company per hour (in memory, per instance).
- Every provider call is written to `usage_events` with tokens, latency and cost from `ai_model_prices`.
- Questions, answers and document text are never logged or audited.

Eval set: `tests/ai-evals/v1` (two fictional companies, 18 cases covering Technical Spec §8.5).

- `npm run ai:eval -- --dry-run`: free, fake models. Checks the harness only.
- `npm run ai:eval`: live Voyage + Claude, about US$0.05–0.30 a run, not in CI. Writes
  `tests/ai-evals/results/<date>.md`. Gate: ≥80% of cases pass and zero invented citations.

## HR requests (M6)

Plan: `docs/plans/m6-hr-requests.md`. Schemas: `packages/shared/src/requests.ts`.

- **Permissions:** every company role holds `requests.create`. Company admins and HR managers also hold
  `requests.manage`.
- **Visibility:** employees and line managers see only the requests they raised. Admins and HR managers see the
  whole company's. A request the caller can't see answers `404`.
- **Database:** migration `0015` and policy `0005` enforce the same rules with RLS and a guard trigger.

| Method & path                    | Who           | Purpose                                                                                                                                                          |
| -------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /hr-requests`              | everyone      | `{ subject, description, category, sourceMessageId? }` → `201`, or `200` + `existing: true`                                                                      |
| `GET /hr-requests`               | everyone      | Own requests, or the company's for HR. Filters: `status` (comma list), `category`, `assignee` (`me`, `unassigned` or an id), `from`/`to` dates, `mine`, `cursor` |
| `GET /hr-requests/assignees`     | HR            | Active admins and HR managers                                                                                                                                    |
| `GET /hr-requests/:id`           | requester, HR | Request, replies and `can` flags (what the caller may do)                                                                                                        |
| `PATCH /hr-requests/:id`         | HR; requester | HR: `status`, `assignedToUserId`, `priority`, `category`, `dueAt`. Requester: `{ status: "closed" }` only                                                        |
| `POST /hr-requests/:id/comments` | requester, HR | `{ body }`. A requester's reply moves "waiting for employee" back to "in progress", and reopens a resolved request within 14 days                                |

**Rules:**

- **Status changes:** see the plan's table. An invalid move answers `409 CONFLICT`. Closed is final.
- **Assignees:** only active admins and HR managers (`400` otherwise).
- **Sensitive data:** South African ID numbers in a subject, description or reply are rejected (`400`).
- **Linking a chat answer:** `sourceMessageId` must be the caller's own abstained assistant message, otherwise
  `404`. HR never gets the link to the employee's chat.
- **Rate limits:** 10 new requests per user per hour, and 60 replies per user per hour.
- **Audit:** `hr_request.created`, `.updated` and `.commented`, with numbers, codes and ids only. Never the text.

**Email:**

- A `notify.email` job is written in the same transaction as the change.
- The templates are `request_created`, `request_status`, `request_comment` and `request_assigned`. Emails carry
  only the request number, category and status, plus a link.
- The worker sends them through Resend when `EMAIL_PROVIDER_API_KEY` and `EMAIL_FROM` are set. Otherwise the jobs
  finish as `cancelled / email_not_configured`.
- Company admins can turn emails off with `PATCH /company { hrRequestEmails: false }`.

## Plans, usage and dashboards (M7)

Plan: `docs/plans/m7-plans-usage.md`. Schemas: `packages/shared/src/usage.ts`. Database: migration `0016`, policy
`0006`.

| Method & path                                                    | Who                     | Purpose                                                                     |
| ---------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `GET /company/entitlements`                                      | any member              | `{ features, aiAvailable, level }`, for display only                        |
| `GET /company/usage`                                             | admin, HR manager       | Plan, seats, units used against the allowance this month. Never rand cost   |
| `GET /company/dashboard`                                         | admin, HR manager       | Totals and safe labels: active users, documents, requests, answers, changes |
| `GET /platform/usage`                                            | OwenTech platform admin | Every company's plan, seats, units and estimated AI cost (totals only)      |
| `GET /platform/health`                                           | OwenTech platform admin | Background job counts                                                       |
| `PUT /platform/companies/:companyId/subscription`                | OwenTech platform admin | `{ planCode, planVersion, status, seatOverride, unitOverride }` → `204`     |
| `GET /platform/companies/:companyId/usage-blocks`                | OwenTech platform admin | Paid usage blocks                                                           |
| `POST /platform/companies/:companyId/usage-blocks`               | OwenTech platform admin | `{ blocks: 1–20, note? }` → `201 { block }` for the current month           |
| `POST /platform/companies/:companyId/usage-blocks/:blockId/void` | OwenTech platform admin | Remove a block → `204`                                                      |

**Rules:**

- **Units:** a database trigger works out each usage event's units from its rand cost and the current unit rate
  (`ai_unit_rates`). The client and the API never send units.
- **Usage month:** the calendar month in South African time.
- **Allowance:** the plan's monthly units (or the override), plus this month's active paid blocks. At 100%, the
  assistant and the admin test search answer `402 AI_ALLOWANCE_EXHAUSTED` before any provider call. HR requests
  keep working. Document embeddings are costed but don't count towards the customer's units.
- **Warnings:** at 80% and 100%, company admins get one email each per month (`notify.email`, template
  `usage_threshold`). Audit: `usage.threshold_reached`.
- **Seats:** active members plus pending, unexpired invitations. Going over the plan's cap answers
  `409 SEAT_LIMIT_REACHED`.
- **Features:** a plan without a feature answers `403 FEATURE_NOT_IN_PLAN`. All MVP features are on every plan.
- **New companies** start on an Essential trial (database trigger).
- **Platform pages** are aggregate only: no conversations, documents, requests or member names. Every view and
  change is audited (`platform.usage_viewed`, `subscription.changed`, `usage_block.granted`/`.voided`).

## Incidents and alerts (M8)

Plan: `docs/plans/m8-incident-alerts.md`. Schemas: `packages/shared/src/incidents.ts`. Database: migration
`0017`, policy `0007`. n8n setup: `n8n/README.md`.

| Method & path                                        | Who                     | Purpose                                                       |
| ---------------------------------------------------- | ----------------------- | ------------------------------------------------------------- |
| `GET /platform/incidents?status=open\|resolved\|all` | OwenTech platform admin | Incidents (one row per problem) with their alert state        |
| `POST /platform/incidents/:id/resolve`               | OwenTech platform admin | `{ note }` (1–300 characters, no ID numbers) → `204`, audited |
| `POST /platform/incidents/:id/retry-alert`           | OwenTech platform admin | Re-send an undelivered alert → `204`, audited                 |

`GET /platform/health` also returns `alerts`: whether alerts are configured, how many are waiting, how many
weren't delivered, and the open incidents.

**What's reported:** see the catalogue in plan §5 (table `incident_event_types`).

- Unexpected 500s, Claude failures, dead-lettered jobs, failing documents, storage failures, undelivered
  emails, a company over its AI allowance or the 20% cost guardrail, and repeated requests for another company.
- Ordinary 404s, validation errors and single retries are not reported.

**Rules:**

- Code reports a problem with `app.record_incident(event_type, detail_code, correlation_id, company_id)`.
  Severity and wording come from the catalogue, and the detail is a short code (`^[a-z0-9_.]{1,64}$`), never
  text.
- Repeats update one incident. An alert is queued at the type's threshold, in the same transaction, and at most
  one follow-up per hour while the problem continues. A new occurrence after "resolved" opens a new incident.
- The worker's notifier posts to `N8N_INCIDENT_WEBHOOK_URL` with `X-OwenTech-Timestamp`,
  `X-OwenTech-Signature: sha256=<HMAC-SHA256(secret, timestamp + "." + body)>` and `X-OwenTech-Delivery`.
  Receivers reject timestamps more than 5 minutes off.
- Retries after 2, 4 … 128 minutes. After 8 attempts the alert is dead-lettered and shown on the Platform page.
- No API or worker role can read the incident tables. Everything goes through the functions.

## Supabase setup (once per project)

Required, in the Supabase dashboard:

1. **Authentication → URL Configuration → Redirect URLs:** add `<APP_URL>/**` (dev: `http://localhost:5173/**`).
   Without it Supabase drops the `next` path and people land on the Site URL instead of their invitation.
2. **Authentication → Sign In / Providers → Email:** keep **Confirm email** on.

The **default email templates work**: `/auth/confirm` accepts all three link formats.

| Link format                                   | Comes from                             | How `/auth/confirm` handles it                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `#access_token=…&refresh_token=…&type=invite` | Default **Invite user** template       | Supabase checks the tokens (`setSession`) before anything is saved; the tokens are removed from the address bar at once; ignored if someone is already signed in, so a link can't swap the account in use. |
| `?code=…`                                     | Default **Magic link** template        | Exchanged automatically by the Supabase client (PKCE). Must be opened in the browser that asked for it.                                                                                                    |
| `?token_hash=…&type=invite` / `&type=email`   | Custom templates (optional, see below) | Exchanged once with `verifyOtp`. Works on any device.                                                                                                                                                      |

**Email templates can only be edited after setting up custom SMTP** (Authentication → Emails → SMTP
Settings). Supabase's built-in email service is for testing only: it sends just to members of the
project's Supabase team and only a few emails an hour. A custom SMTP provider (e.g. Resend, Brevo, Postmark)
is needed before real customers are invited anyway. Once it is set up, these templates are recommended
(magic links then also work across devices):

- **Invite user:** `<a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite">Accept the invitation</a>`
- **Magic link:** `<a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email">Sign in</a>`

`{{ .RedirectTo }}` is always `<APP_URL>/auth/confirm?next=…` (built by the API and the web app), so the `&`
is correct.

## Rate limits

In memory, per API instance (move to Postgres/Redis before running more than one instance).

| Limit                               | Default      | Key                                                                   |
| ----------------------------------- | ------------ | --------------------------------------------------------------------- |
| All `/api/v1` traffic except health | 300 / minute | IP                                                                    |
| Every authenticated request         | 120 / minute | user                                                                  |
| `POST /company/invitations`         | 100 / hour   | company                                                               |
| `GET /invitations/:id` + accept     | 30 / 10 min  | user                                                                  |
| Tenant-mismatch audit rows          | 20 / 10 min  | user (requests are still rejected after that, just not audited again) |

## Tests

| Layer                                 | Where                                                                                                      | Command                    |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| Invitation lifecycle (API, in memory) | `apps/api/test/invitation-lifecycle.test.ts`                                                               | `npm test`                 |
| Database rules (preview/accept, RLS)  | `apps/api/test/integration/rls.int.test.ts`                                                                | `npm run test:integration` |
| Lifecycle on Postgres via the API     | `apps/api/test/integration/store-flows.int.test.ts`                                                        | `npm run test:integration` |
| Web pages                             | `apps/web/src/pages/AcceptInvitationPage.test.tsx`, `AuthConfirmPage.test.tsx`, `lib/safeRedirect.test.ts` | `npm test`                 |
