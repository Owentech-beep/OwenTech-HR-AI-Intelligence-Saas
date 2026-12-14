# M7 plan: plans, entitlements, usage and dashboards

Status: **approved by Owen (2026-12-14), all eight recommendations accepted.** Built on `feat/m7-plans-usage`.

Sources: `docs/implementation-roadmap.md` M7; PRD §5.5 (company dashboard), §5.6 (OwenTech operations
dashboard), §5.8 (plan and usage enforcement), §10 (pricing); Technical Spec §5 (commercial tables), §9 (usage
limits); cost model B2 (unit maths); ADR-009 (plans live in the database); skill `cost-and-usage-control`.

## Scope verdict: in milestone M7

## 1. Request in one sentence

Each company has a plan that sets its seats, its monthly AI allowance and its features. The server enforces
all three, warns at 80% and 100% of the allowance, and stops paid AI calls at 100% unless OwenTech has added a
paid usage block. Companies get a usage dashboard, and OwenTech gets an operations dashboard that shows only
totals.

## 2. What exists and what is missing

| Already there                                                                          | Missing                                                      |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `plan_catalog` with Essential, Professional and Business v1 (draft)                    | a plan for each company (`tenant_subscriptions` is empty)    |
| `usage_events`: tokens, model, latency and cost in USD and ZAR for each assistant call | `standard_units_consumed` is always empty                    |
| a versioned model price list (`ai_model_prices`)                                       | a versioned **unit rate**                                    |
| per-user and per-company rate limits                                                   | quota, seat and feature checks                               |
| `companies.employee_limit` and `monthly_ai_credit_limit` (unused)                      | metering for the admin "Test search" and document embeddings |
| the Fernly gauge, stat cards and the "Usage" nav item (soon)                           | the usage page, the platform page, and the 80%/100% warnings |

## 3. User stories

- **Company admin or HR manager:** I can see seats used, AI units used against our allowance, our documents,
  request volume and response times, and what the assistant couldn't answer, so I know how the product is used.
- **Company admin:** I'm warned in the app (and by email, once email is set up) at 80% and 100% of our
  allowance.
- **Employee:** when the company's allowance is used up, the assistant tells me plainly and I can still raise an
  HR request.
- **Company admin:** I can't invite past our seat cap, and I'm told why.
- **OwenTech (platform admin):** I can see every company's plan, seats, units, estimated AI cost and cost as a
  share of its fee. I can change a company's plan and add a paid usage block. I never see conversations.

## 4. How units work (plain language)

A **standard unit** is a price yardstick, not a count of questions. One unit is what an "average" question costs
us: 5,000 tokens in and 1,000 tokens out, with 70% of questions on Haiku and 30% on Sonnet. At today's prices
that is **US$0.0067 = R0.117048** (cost model B2).

Every metered call is costed in rand from the price list (already done in M5), then:

```
units = cost in rand ÷ rand per unit (the unit rate in force when the call was made)
```

So a typical Haiku answer uses about **0.15 units** and a typical Sonnet answer about **3 units**. The rate is a
database row with a start date, like the model prices. Changing it never changes past events, because each event
stores the id of the rate it used.

## 5. Acceptance criteria

1. Every company has exactly one current subscription. New companies start on an **Essential trial**, and
   existing dev companies are given one by the migration.
2. Limits come from the company's plan version. A per-company override (the existing `employee_limit` and
   `monthly_ai_credit_limit` columns) is set only by a platform admin, for contracted or Enterprise terms.
3. **AI quota:** before any paid AI call (an assistant question, or the admin "Test search"), the server checks
   `used < allowance + paid blocks` for the current month.
   - Below that, the call goes ahead.
   - At or above it, the API returns `402 AI_ALLOWANCE_EXHAUSTED` and **nothing reaches Claude or Voyage**.
   - The call that crosses 100% is allowed to finish. With one answer at a time per conversation and the
     per-company rate limit, the overshoot is a few units at most.
4. **Units are stored on every new usage event**, together with the unit rate's id. Old events are filled in
   once by the migration (dev data only).
5. **Idempotent:** retrying a request with the same key never meters twice. The unique key already exists, and
   a test proves it.
6. **Warnings:** the first event that takes a company past 80% (and again past 100%) records one alert for that
   month. That shows a banner to admins and HR managers and queues one email to company admins (skipped while
   email isn't configured, as in M6). Each warning fires once per threshold per month.
7. **Seats:** active members plus pending, unexpired invitations must stay within the seat cap. Creating an
   invitation and accepting one are both refused when the company is full (`409 SEAT_LIMIT_REACHED`).
8. **Features:** each plan's `features_json` lists its features (`assistant`, `knowledge`, `hr_requests`,
   `email_notifications`, `usage_dashboard`). Routes check the feature on the server (`403 FEATURE_NOT_IN_PLAN`).
   For M7 every plan has every MVP feature, so nothing changes for users, and the switches are ready for
   later.
9. **Customers see units, never rand cost.** Provider cost appears only on the OwenTech dashboard.
10. **Exit:** an automated test puts a tenant at 100% and shows that assistant questions and Test search are
    refused without a provider call. A paid block then lets calls through again.

## 6. Data model and migrations (need your approval)

Migration `0016_plans_usage.sql`, additive. It drops nothing and deletes no data.

- **`ai_unit_rates`** (global, versioned): `zar_per_unit` numeric, `basis_note`, `effective_from`/`effective_to`.
  Seeded with R0.117048 from 2026-12-01.
- **`usage_events`:** add `ai_unit_rate_id` and `counts_toward_allowance` (boolean), and allow a new event type,
  `document_embedding`.
  - Document embeddings are costed for OwenTech's reports but **don't count** toward the customer's
    allowance. The spec accounts for them separately.
  - The migration fills in units for existing rows.
- **`plan_catalog`:** add `usage_block_units` and `usage_block_price_zar` (1,000 units for R599, the PRD's
  hypothesis). Fill in `features_json` on the three draft plans.
- **`tenant_subscriptions`:** at most one current subscription per company (a partial unique index on
  trial/active/past_due), with `current_period_start` and `current_period_end`. Backfilled as an Essential trial.
- **`usage_blocks`:** `company_id`, period, units, price in ZAR, `granted_by`, note and status (active/void).
  Only platform admins can write to it, and each grant is audited.
- **`usage_alerts`:** `company_id`, period start, threshold (80 or 100). Unique, so each fires once.
- **Functions (security definer, membership-checked):**
  - `app.company_usage_summary()`: the current company's totals. Today's RLS shows a user only their own usage
    rows, so a company total needs a checked function.
  - `app.seat_usage()`.
  - Seat checks inside `app.accept_invitation` and `app.platform_create_company`, which also creates the trial
    subscription.
- **Policy `0006_m7_usage_grants_and_rls.sql`:** RLS and grants for the new tables, plus cross-tenant tests.

**The month** is the calendar month in South African time (00:00 on the 1st, SAST). Once a billing provider
exists, the subscription's own period can replace it, and the code already reads the period from one place.

## 7. API changes

- **Tenant (company admin and HR manager):**
  - `GET /api/v1/company/usage`: plan, seats used/cap, units used/allowance/blocks for the month, 80/100 state,
    units per day.
  - `GET /api/v1/company/dashboard`:
    - active users this month (members who asked a question or raised a request);
    - documents by status;
    - requests by status;
    - median time to first HR response;
    - abstention reasons and feedback up/down counts (totals only, no question text);
    - the 10 latest document and admin changes from the audit log (safe labels only).
- **Every signed-in member:** `GET /api/v1/company/entitlements`: the features in the plan, and whether the
  assistant is available this month. The UI uses it to show the "allowance used up" state.
- **Platform admin only:**
  - `GET /api/v1/platform/usage`: for each company, its plan, status, seats, units, estimated cost in ZAR,
    cost as % of the monthly fee (guardrail 20%), and an over-80% flag. Totals only.
  - `PUT /api/v1/platform/companies/:id/subscription`: change the plan or version, or set overrides (audited).
  - `POST /api/v1/platform/companies/:id/usage-blocks`: add a paid block (audited).
  - `GET /api/v1/platform/health`: job queue counts (pending, failed, dead-letter) and worker heartbeat.
    Incidents and n8n status come in M8 and show as "coming in M8".
- **Enforcement hooks:**
  - a quota check in the assistant service before retrieval;
  - the same check in knowledge search;
  - a seat check in the invitation service;
  - feature middleware on the assistant, knowledge and request routes.

## 8. UI changes (Fernly look, existing primitives)

- **`/usage` (company admin and HR manager)**, replacing the "soon" page:
  - a units gauge with an 80%/100% marker;
  - stat cards for seats, active users, documents and requests;
  - units per day (Fernly bar analytics);
  - requests by status and the median response time;
  - the top abstention reasons and the feedback trend;
  - a "recent changes" list.
- **Home:** an 80%/100% banner for admins and HR managers.
- **Assistant:** when the allowance is used up, the composer is replaced by "This month's AI allowance is used up.
  Your HR team can still help" with a **Create HR request** button.
- **Invitations:** "Seats 48 / 50" next to the invite form, and a clear message when the company is full.
- **`/platform` (platform admins only):**
  - a companies table (plan, status, seats, units %, est. cost, cost % of fee, flags);
  - a drawer to change the plan or add a usage block;
  - a small health panel.
- **Nav:** "Usage" loses its "soon" tag, and a "Platform" item appears only for platform admins. I'll also take
  the stale "soon" tags off the Assistant and HR requests items, which are live since M5 and M6.

## 9. Work split

- **backend-database-engineer:** `database/migrations/0016_*`, `database/policies/0006_*`, `apps/api/src/usage/`
  (new: unit maths, quota, seats, entitlements, summaries), platform routes, the integration tests.
- **ai-rag-engineer:** metering hooks in `apps/api/src/assistant/` and `apps/api/src/knowledge/` (the quota check
  before calls, units on events, ingestion embedding events in the worker).
- **frontend-engineer:** `apps/web/src/pages/UsagePage.tsx`, `PlatformPage.tsx`, the banners and the assistant's
  exhausted state, nav.
- **Lead:** shared Zod schemas in `packages/shared/src/usage.ts`, wiring and final review.
- **saas-security-reviewer:** a read-only review at the end (platform-only endpoints, RLS, aggregate-only data).

## 10. Tests to add

- **Unit:**
  - unit conversion with exact decimals (Haiku, Sonnet, mixed fallback, zero tokens, rounding);
  - the rate chosen by date;
  - the quota boundary at 99%, 100% and 101%, with and without a block;
  - the month boundary in SAST (23:59 on the 31st vs 00:00 on the 1st);
  - the seat count with pending and expired invitations.
- **API:**
  - at 100%, the assistant and Test search return 402, and the fake provider is **never called**;
  - adding a block re-enables them;
  - an idempotent retry doesn't double-meter;
  - the 80% and 100% alerts are recorded once and one email job is queued;
  - the seat cap is enforced on invite and accept;
  - feature-off returns 403;
  - employees and line managers can't read company usage;
  - non-platform users get 404 on `/platform/*`;
  - the dashboard response contains no question text and no names.
- **Integration (dev database):**
  - RLS on `usage_blocks`, `usage_alerts` and subscriptions, tested from another company;
  - `company_usage_summary` refuses a non-member;
  - the partial unique subscription index;
  - the backfill is safe to run twice.
- **Web:**
  - the usage page states (loading, error, 0%, 85%, 100%);
  - the exhausted composer;
  - the platform table is hidden from non-platform users.

## 11. Risks

- **Concurrent calls past 100%:** bounded and accepted (criterion 3). A strict reservation would hold a lock
  across a Claude call, which is worse.
- **The in-memory rate limits** still assume one API instance (noted in M4). That doesn't change in M7.
- **The dashboard leaking personal data:** responses carry totals and safe labels only, and a test checks
  that no free text comes back.
- **Draft prices:** enforcement uses the draft plans as they are. Changing a price or allowance is a new
  version row, with no redeploy.

## 12. Questions for Owen (my recommendation first)

1. **Unit counting.** Cost-based as in the spec (about 0.15 units for a Haiku answer, about 3 for Sonnet)?
   _Recommended._ The alternative is a flat 1 unit per question, which is simpler to explain but ignores cost.
2. **Month.** The calendar month in SA time until there's a billing provider? _Recommended._
3. **Seats.** Count every active member plus pending invitations (admins and HR included)? _Recommended._
4. **At 100%.** Block AI. OwenTech adds paid blocks by hand on the platform page (1,000 units for R599) and
   invoices them outside the app until a payment provider is chosen? _Recommended._ Company admins see "contact
   OwenTech to add more".
5. **Features.** Keep every MVP feature (including M6's priority and assignment) on all plans for the pilot,
   with server-side switches ready for later? _Recommended._
6. **New companies** start on an Essential trial, and the platform admin changes the plan? _Recommended._
7. **Document embeddings** are costed for OwenTech but don't use up the customer's units? _Recommended._
8. **Approve migration `0016_plans_usage.sql` and policy `0006_m7_usage_grants_and_rls.sql`** for the dev
   database.

## 13. Changes during implementation

- **Units are worked out by the database.** A `BEFORE INSERT` trigger on `usage_events` sets `units` from the
  rand cost and the active `ai_unit_rates` row, so no code path can send its own unit count.
- **Warnings are checked after the answer is saved**, in their own transaction, not the same one. The check is
  idempotent (one alert per company, month and threshold), and a failure is logged without failing the answer.
- **Platform endpoints answer `403`, not `404`, for non-admins.** They reuse the existing `requirePlatformAdmin`,
  like the M2 platform routes.
- **New companies get their trial from a database trigger**, so every way of creating a company is covered.
- **No seats line beside an invite form.** The web app has no invite form yet (invitations are made through the
  API), so seats show on the Usage page, and the API answers `409 SEAT_LIMIT_REACHED`.
- **Units show to two decimals** in South African format (for example 850,12), because a typical answer is
  about 0,15 units.
