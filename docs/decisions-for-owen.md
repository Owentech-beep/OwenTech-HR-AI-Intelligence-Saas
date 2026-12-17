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
3. Do buyers accept Essential R2,999 / Professional R7,499 / Business R14,999 a month when shown the full value? (Prices end in 999 since 2026-12-15, migration 0019.)
4. Which customer HR/payroll systems matter, and which is the source of truth for employee/leave data?
5. Who may view employee requests, chat histories and approval records? (Default in the design: conversations private to the employee; HR sees escalated requests only.)
6. Retention periods for conversations, requests and audit logs; deletion and data-location expectations. **Defaults set in F3 below; confirm in the POPIA review.**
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

## F. Security review questions: decided by Claude at Owen's request (2026-12-15)

Owen asked Claude to decide the open questions from the M9 security review. These are the working decisions;
the two marked **confirm** are legal/policy calls that the professional POPIA review (section D) should check
before real employee data goes in.

1. **Public sign-up: turn it OFF in Supabase.** Checked 2026-12-15: the dev project still allows sign-up, so
   anyone holding the public (anon) key could create an account. Nobody needs to: people join only by
   invitation (the API's admin invite) and sign in with `shouldCreateUser: false`, both of which still work
   with sign-up off. A stray account can't see any company (no membership), but it is noise and an abuse
   path. **Owen:** Supabase dashboard → Authentication → Sign In / Providers → turn off "Allow new users to
   sign up" → Save. Do the same on staging and production when they are created.
2. **`trust proxy`: keep 1 hop.** Already set in `apps/api/src/app.ts`; Render (and Vercel) put exactly one
   proxy in front of the app. If M10 adds another layer (e.g. Cloudflare in front of Render), raise it to 2,
   or rate limits would key on the proxy's address instead of the user's. Re-check when the host is set up.
3. **Retention (confirm):**
   - Assistant conversations: 12 months after last activity (already built, M9, `CONVERSATION_RETENTION_MONTHS`).
   - HR requests, their comments and their linked conversations: **3 years after the request is closed**,
     then deleted. Three years matches the Basic Conditions of Employment Act's record-keeping period, and
     POPIA section 14 says no longer than needed.
   - Audit events: **3 years**, then deleted.
   - A cancelled company's data: deleted 90 days after cancellation, unless the contract says otherwise.
   - The HR-request and audit purges are built (M10, migration 0021, 2026-12-17): a nightly worker job, never
     under 36 months (`HR_REQUEST_RETENTION_MONTHS`, `AUDIT_RETENTION_MONTHS`). The cancelled-company purge is
     still to come, with offboarding, before the first paying customer.
4. **Signed upload links (~2 h): accepted.** Supabase fixes this period; it can't be shortened. The risk is
   small: each link allows one upload to one path the server chose, never overwrites (`upsert: false`), the
   bucket refuses anything over 10 MB, and the worker re-checks the file type before anything is read. A
   leaked link could at most put one file in place of the one the admin meant to upload, and that file still
   goes through every check.
5. **Cross-border processing by US AI providers (confirm):** go ahead for the pilot on these terms:
   - only HR policy documents and employees' questions are sent: no ID numbers (blocked at upload), bank,
     medical or disciplinary data (out of scope in the MVP);
   - use the providers' API terms that exclude training on customer data, and record their retention
     periods in the subprocessor list;
   - tell customers in the contract and privacy notice that processing happens outside South Africa, and on
     which legal basis (POPIA section 72);
   - the professional POPIA review checks this before the first paying customer.
