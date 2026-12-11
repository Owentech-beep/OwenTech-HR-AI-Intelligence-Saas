# Decisions and actions for Owen

Things Claude cannot (and should not) decide or do for you. Tick them off as you go.

## A. Needed before M1/M2 can be fully built and tested

- [ ] **Approve the ADRs** in `architecture-decisions.md` (Drizzle, Tailwind, npm workspaces, Supabase cloud for dev).
- [ ] **Create a GitHub account/repo** (private) for `owentech-hr-intelligence` so CI can run. Tell Claude the repo name; Claude will not push without your OK.
- [ ] **Create a Supabase project for dev/staging** (free tier is fine to start). Region: pick the closest available to South Africa and note it for POPIA review. Put its URL/keys in your local `.env` only — never paste them into chat or code.
- [ ] **Create an Anthropic API account** (separate from your Claude Code subscription) with a spending limit. Needed from M5.
- [ ] **Create a Voyage AI account.** Needed from M4.

## B. Needed before staging (M8–M10)

- [ ] n8n Cloud Starter account (internal alerts only).
- [ ] Resend account + a domain you control for sending email.
- [ ] Render (and optionally Vercel) account.
- [ ] `OWENTECH_ALERT_EMAIL` — which inbox receives incident alerts?

## C. Product decisions (PRD §14)

1. Which first vertical (manufacturing, logistics, hospitality, retail/franchise)?
2. Which 2–3 design partners will share non-sensitive policy documents?
3. Do buyers accept Essential R2,999 / Professional R7,500 / Business R15,000 when shown the full value?
4. Which customer HR/payroll systems matter, and which is the source of truth for employee/leave data?
5. Who may view employee requests, chat histories and approval records? (Default in the design: conversations private to the employee; HR sees escalated requests only.)
6. Retention periods for conversations, requests and audit logs; deletion and data-location expectations.
7. Payment provider and transactional email provider.
8. Support hours and SLA you can actually honour.
9. Which modules go in the first paid pilot.

## D. Legal / privacy gate — before any real employee data

- [ ] Professional POPIA review: responsible party vs operator roles, data-processing agreement, privacy notice for employees, cross-border transfer to AI providers, retention, incident procedure.
- [ ] Subprocessor list (Supabase, Anthropic, Voyage, Render, n8n, Resend, Sentry).
- [ ] Customer contract / terms of service.

## E. Notes on the handoff documents

- The cost model jumps from Part B to Part D (no Part C) — nothing seems missing, just numbering.
- Model names/prices (Haiku 5.5, Sonnet 5.5, `voyage-4-lite`) and FX rates must be re-checked before launch; they are config values in the code, not hard-coded.
