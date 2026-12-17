# M9 plan: hardening (security, AI evals, E2E, accessibility)

Status: **approved by Owen (2026-12-15), all five recommendations accepted.** Branch `feat/m9-hardening` (from
`main` after PR #13).

Sources: `docs/implementation-roadmap.md` M9; Technical Spec §8.5 (AI evaluation), §12 (security and privacy
engineering), §16 (testing strategy), §17 (CI/CD), §18 (technical readiness); PRD §11 (non-functional) and §15
(MVP complete); `docs/threat-model.md`.

## Scope verdict: in milestone M9

No new product features. M9 proves that what exists is safe and works, and fixes what fails. Deployment, backups,
the real inbox alert email and load measurement stay in M10.

## 1. Where we stand (checked 2026-12-15)

| Area             | Have                                                                  | Missing                                                                                             |
| ---------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| AI evals (§8.5)  | 18 cases covering all 10 spec cases, two fictional companies, scorer  | Only a dry run with the fake model (7/18, not meaningful). A live run needs the Anthropic key.      |
| Tenant isolation | Full suites for M2 and M3 in `tests/tenant-isolation/`                | M4–M8 checks are scattered or thin; usage and incidents have none; no all-routes × all-roles matrix |
| CI               | Format, lint, typecheck, unit tests, build, bundle secret grep        | Database and isolation tests (spec §17); secret scan of the git history (§18)                       |
| E2E (§16)        | Nothing (`npm run test:e2e` is listed in CLAUDE.md but doesn't exist) | Playwright and the six journeys                                                                     |
| Accessibility    | Nothing                                                               | Automated axe checks and a keyboard pass on key screens                                             |
| Web CSP (T17)    | API uses helmet                                                       | A Content-Security-Policy for the built web app                                                     |
| Retention (§12)  | Nothing                                                               | Conversations are kept forever                                                                      |

## 2. User stories

1. As OwenTech, one command scores the assistant against the full eval set with the real model and gives a
   pass/fail report.
2. As OwenTech, I know no Company A user can reach any Company B data, for every resource built so far, and CI
   checks it on every PR.
3. As OwenTech, the main journeys run automatically in a real browser: sign in → ask → escalate → HR resolves →
   document replaced → new answer, plus the incident simulation.
4. As an employee who uses a keyboard or a screen reader, I can use sign-in, the assistant and requests.
5. As a company, our employees' chats are not kept forever: old conversations are deleted automatically.

## 3. Acceptance criteria (exit gate)

- **Live eval:** ≥ 80% of cases cited or safely abstained, and **zero invented citations**; report saved in
  `tests/ai-evals/results/`.
- **Tenant isolation:** suites for M4–M8 (retrieval, conversations/messages/citations/feedback, HR
  requests/comments, usage, incidents) plus a **role matrix** that calls every API route as every role and
  compares the result with the RBAC map.
- **CI** runs the database and isolation tests against a throwaway Postgres + pgvector, and a git-history secret
  scan.
- **E2E:** journeys 1–5 pass locally; journey 6 (incident) passes through the n8n mock. The real inbox email is
  checked in M10 (staging).
- **Accessibility:** zero serious or critical axe findings on the key screens; main flows work by keyboard;
  reduced motion respected. The Fernly look is unchanged.
- **Retention:** conversations older than the configured number of months (default 12) are deleted by a nightly
  job, tested, audited by count.
- **Security review:** the read-only reviewer agent has no open high findings.

## 4. Decisions (Owen, 2026-12-15)

1. **Anthropic key now.** Owen adds the key with a small prepaid credit (about US$5) for the live eval. One run
   should cost well under US$0.50. Voyage stays on the free tier; the eval batches its calls.
2. **CI database:** a throwaway Postgres + pgvector service container in GitHub Actions, with our migrations and a
   small Supabase stand-in (roles, `auth` schema). CI never touches the dev Supabase.
3. **Retention:** a nightly job deletes conversations (with their messages and citations) older than
   `CONVERSATION_RETENTION_MONTHS` (default 12). HR requests and audit events are not touched.
4. **Security review** by the `saas-security-reviewer` agent at the end of M9.
5. **E2E against dev Supabase,** with fictional `E2E …` companies created and removed by each run, and one-time
   dev sign-in links (service key, dev only, no emails).

## 5. How E2E works

- Playwright drives a real browser against the local app and the dev Supabase.
- Each run seeds its own fictional companies and removes them at the end. _(Changed in step 4: one permanent
  `E2E Protea (synthetic)` company whose run data is removed; see §10.)_
- Sign-in uses a one-time link generated with the service key, so no email is sent.
- AI and embeddings use the fakes, so E2E is free and not slowed by Voyage's free tier. Real AI quality is the
  live eval's job.

## 6. Data model / migrations

One additive migration for retention: a worker-only function that deletes expired conversations for all
companies in batches and returns counts (no content). No other schema changes.

## 7. API and UI changes

- API: none, except fixes the tests turn up.
- UI: accessibility fixes only (labels, focus order, contrast, ARIA). A CSP for the built web app, written and
  tested in M9; the host applies it in M10.

## 8. Work split and order

Lead (main session): isolation suites and role matrix → CI database job and secret scan → retention job →
Playwright and journeys → accessibility and CSP → live eval and fixes. Then the `saas-security-reviewer` agent
reviews the whole codebase (read-only) and the Lead fixes its findings.

## 9. Risks

- The eval may fail at first. Fixes to the prompt or retrieval are high-risk changes and go back to Owen.
- Database tests in CI need a Postgres that looks enough like Supabase.
- E2E on the shared dev database depends on reliable cleanup.
- Out of scope: p95 < 500 ms needs the agreed pilot load; measured on staging in M10.

## 10. Changes during implementation

- **Step 1 done (2026-12-15): role matrix and M4–M8 isolation suite.**
  - `tests/tenant-isolation/role-matrix.test.ts` calls all 48 API routes as 7 kinds of caller (signed out, no
    company, platform admin, and each company role) and compares the answers with the RBAC map. It reads the
    routes from the running app, so a new route fails the test until it is classified. Checked by breaking one
    entry on purpose: the test failed as expected.
  - `tests/tenant-isolation/m4-m8-isolation.suite.ts` attacks search, conversations, messages, feedback, HR
    requests, comments, assignees and the usage dashboards from Company A, and checks that a company admin
    can't read an employee's conversation. It runs on the in-memory stores (8/8) and on the dev database with
    RLS (8/8, about 6 minutes because every call crosses to the remote database).
  - The test harness can now take the real `PgUsageStore` (`usageStore` option).
  - The database run adds a rolled-back price row for the fake embedder: the assistant rightly refuses to call
    an unpriced model.
- **Step 2 done (2026-12-15, PR #14 run 49528730077): CI database job and secret scan, all three CI jobs green.**
  - New CI job `database`: a throwaway Postgres 17 + pgvector 0.8 container (the dev project's versions),
    `database/ci/supabase-stand-in.sql`, all migrations (applied twice, to prove re-running changes nothing),
    then `npm run test:integration` (database and tenant-isolation tests). Never touches Supabase.
  - The stand-in copies Supabase's roles as read from dev: `postgres` is not a superuser but can bypass RLS
    (it seeds test data); the security checks run as `app_api`/`app_worker`, which never can. It also copies
    Supabase's default grants to `anon`/`authenticated`, so the tests prove our migrations revoke them.
  - First CI run (PR #14): migrations applied cleanly; the tests failed because the stand-in's `postgres` lacked
    BYPASSRLS. Fixed after checking dev's role attributes.
  - gitleaks' first run found 7 matches, all reviewed as false positives (fake test secrets, fictional eval
    document keys, the threat model's list of secret kinds). They are excused by exact line pattern in
    `.gitleaks.toml`, not by folder, so a real key in those files would still be caught.
  - In CI, a missing database URL now fails the run instead of quietly skipping every database test.
  - New CI job `secret-scan`: gitleaks v8.30.1 (release checksum verified) over the whole git history, with
    findings redacted. `.gitleaks.toml` allowlists the two sanitiser test files that hold fake keys on purpose.
  - Result: 24 migration files applied, the second run applied 0, and 149/149 database and isolation tests
    passed (none skipped) in 16 s, against about 6 minutes on the remote dev database.
  - Third fix on the way: the stand-in's `extensions` schema is now owned by `postgres` as on Supabase (policy
    0003's grant to app_api/app_worker only works when the grantor owns the schema), `auth.users` has
    `deleted_at`, and a minimal `storage.buckets` lets migration 0012 create the private bucket.
  - Not tried locally: this machine has no Docker and its Postgres installs have no pgvector, and running the
    downloaded scanner locally was blocked by the session's safety checks. The first GitHub run is the proof.
- **Step 3: conversation retention.**
  - Migration `0018_conversation_retention.sql` (additive: one index, one function) and policy
    `0008_m9_retention_grants.sql`: `app.purge_expired_conversations(months, batch)`, callable by `app_worker`
    only. It deletes the oldest inactive conversations with their messages, citations and feedback, and writes
    one audit row per company with counts only (`assistant.conversations_expired`).
  - **Conversations linked to an HR request are kept** for as long as the request exists. The request points at
    the conversation and at the escalated answer, and HR requests are out of scope (decision 3). HR never sees
    the chat itself, so a later option is to detach the link and delete the chat; that needs a change to
    `hr_requests` and Owen's decision.
  - `usage_events` stay (billing history; no chat text or message link). Cited documents stay.
  - Worker loop: first run 60 s after start, then daily, batches of 200, at most 50 batches per run. Logs counts
    only. Setting `CONVERSATION_RETENTION_MONTHS` (1–120, default 12).
  - Result: CI 155/155 database tests (run 49530675283). Applied to the dev database on 2026-12-15 (`0018` and
    policy `0008`); the retention test then passed 6/6 against dev, rolled back.
- **Flaky web test fixed:** "landing page with live pricing" failed once under a full parallel run because
  Testing Library waits only 1 s for a lazily loaded page. The shared web test setup now waits up to 5 s.
- **Step 4: browser journeys (Playwright).** `npm run test:e2e` (local only, needs the dev project; stop
  `npm run dev` first, the setup checks).
  - `apps/api/scripts/e2e-stack.ts` runs the real API and worker on port 3100 (web on 5174) with three swaps: a
    stand-in model that quotes the cited passage (free and predictable, so "the answer changed after the
    replacement" can be checked), the fake embedder under its own model name `e2e-fake-embed` (priced at 0),
    and invitation links saved to a temp folder instead of emailed. Incident alerts go to an in-process n8n
    stand-in that checks the signature and the allowlist like n8n does, with a fresh secret per run. Refuses
    staging/production; never bundled (tsup builds only the server and worker).
  - Journeys: (4a) the admin uploads a leave policy, (1) an invited employee accepts and gets a cited answer,
    (2) an unsupported question becomes an HR request, (3) the HR manager replies and resolves it and the
    employee sees it, (4b + 5) the admin replaces the policy and the next answer quotes the new text, (6) an
    incident alert reaches the n8n stand-in and the OwenTech owner resolves it on the Platform page.
  - **Deviation from decision 5:** companies can't be "created and removed" because `audit_events` is
    append-only (a trigger blocks deletes) and references the company. So there is one permanent synthetic
    company with permanent `@example.com` accounts (admin, HR manager, OwenTech owner). Each run deletes what
    it created: conversations, requests, documents with their stored files, jobs, usage records, invitations
    and the invited employee's account; the owner's platform-admin grant exists only during the run. Audit rows
    stay and grow by about 40 per run.
  - The incident journey's notifier delivers every due alert in the dev outbox, so dev alerts waiting at that
    moment are marked sent to the stand-in. Dev only; production is never touched.
  - There is no invite screen in the web app yet, so journey 1 creates the invitation with the same API call a
    screen would make; everything after that is in the browser.
  - **Bug found and fixed:** the page-change animation (Fernly rebuild, 2026-12-13) rebuilt the assistant
    screen when the first question changed the address from `/assistant` to `/assistant/<id>`, so the answer
    still on its way was lost and the employee saw an empty conversation until reloading. Moving inside the
    assistant no longer counts as a page change (`pageTransitionKey`, with a unit test).
  - Result: 8/8 (setup, six journeys, clean-up) in 5.0 minutes against dev; afterwards 0 run rows and 0 stored
    files left in the E2E company.
- **Step 5: accessibility and the web CSP.**
  - **CSP:** `apps/web/src/securityHeaders.ts` is the one source of the web app's security headers: a
    Content-Security-Policy allowing only the app's own files, our API and Supabase (no `unsafe-inline`, no
    `unsafe-eval`, nothing may frame the app), plus `nosniff`, `X-Frame-Options: DENY`, a referrer policy and a
    permissions policy. Outside localhost it requires https and adds `upgrade-insecure-requests`. `vite preview`
    sends them; the host copies them in M10. Unit tests: `securityHeaders.test.ts` (6).
  - **E2E now runs the built app** (`vite build` + `vite preview` under the CSP) instead of the dev server, so
    the journeys prove the policy: every E2E test fails on any CSP violation (`tests/e2e/support/guards.ts`).
    A test injects an inline script and checks it is blocked (T17).
  - The CSP check found one thing on its first run: Vite inlines the smallest Fontsource subsets as `data:` fonts,
    so `font-src` allows `data:` (a font can't run code).
  - **Accessibility:** axe (WCAG 2.2 A/AA rules) in light and dark themes, failing on serious/critical findings:
    seven screens inside the journeys (documents, accept invitation, cited answer, unanswered question, new request
    from the chat, request as HR and as the employee, platform incidents) and eleven in `tests/e2e/screens.spec.ts`
    (landing, pricing, sign-in, not found, home, empty assistant, requests, new request, usage, account, help).
    Moderate/minor findings are attached to the Playwright report, not failed.
  - **Keyboard:** sign-in fields reachable with visible focus (the form is not submitted: it would send a real
    email); skip link first and into the page; account menu opens with Enter, closes with Escape and returns focus;
    a question asked and an HR request created with the keyboard only.
  - **Reduced motion:** browsing three pages with reduced motion shows no sliding or scaling, and a control run
    without the setting does (so the check can see movement). It watches both inline transforms and the browser's
    own animations (Motion runs its animations on the browser's own engine).
  - **Fixes from the findings** (look otherwise unchanged):
    - Light-theme text colours were below WCAG AA (4.5:1) on the page background, so `--muted-foreground`,
      `--faint`, `--warning` and `--danger` are each a shade darker (the smallest change that passes; dark theme
      unchanged, it already passed).
    - The account menu and company buttons are now named by their visible text (WCAG 2.5.3 "label in name"), with
      the purpose read out to screen readers; the name and role stay readable when they are hidden on small screens.
    - The assistant's question box showed no keyboard focus; the box now gets an outline when the field has focus.
  - E2E types now have their own `tests/e2e/tsconfig.json` (with the DOM types for code that runs in the page),
    checked by `npm run typecheck`.
  - **Found by the journeys on the slow dev database:** after HR changed a request's status, the menu jumped back
    to the old value for several seconds until the page reloaded (the save itself took about 6 s). The request
    page now shows the change the server confirmed straight away, then refreshes the rest.
  - Result (2026-12-15): `npm run test:e2e` 16/16 (setup, six journeys, nine screen checks, clean-up) in 7.4
    minutes; web unit tests 208/208. The earlier runs that failed are described above (fonts, contrast, button
    names, and two faults in the new tests themselves).
  - **Still flaky:** the web unit test "landing page with live pricing" failed once more in a full parallel run
    and passed alone (19/19) and in the next full run (208/208), even with the 5 s wait. Not fixed yet.
    _Fixed 2026-12-17:_ the cause was the test time limit, not the wait. Vitest stops a test after 5 s, the same
    as the 5 s findBy* wait, so the longer wait never helped. The first test in a file loads its pages from cold,
    which took over 5 s with three suites running at once (the landing test and the assistant empty-state test
    failed in about 6 of 9 such runs). The test limit is now 15 s (`vite.config.ts`) and the wait 10 s
    (`src/test/setup.ts`). Afterwards: 35 of 36 runs passed with three suites at once. Single runs never failed.
- **UI change requested by Owen (2026-12-15): loader, pricing layout and prices ending in 999.**
  - Loader: the "Luma spin" component (21st) as `components/ui/LumaSpin.tsx` (`LumaSpin` + `LoadingState`), in the
    brand green, animation in `index.css` (its inline `<style jsx>` is Next.js-only and the CSP blocks inline
    styles). Used by the 20 page and panel loading messages; the visible text stays and is what screen readers
    read; it stands still with reduced motion.
  - Pricing: the 21st "Pricing" component's layout in the Fernly theme (recommended card raised in the middle,
    side cards leaning in on desktop, price counting up into view, divider, button, small print). No annual switch
    (Owen's choice: monthly only, no annual billing yet), so no confetti. NumberFlow was not used: its styles need
    CSP exceptions, and the existing Motion count-up does the job. The badge says "Recommended", not "Popular":
    with no customers yet, "popular" would be an invented claim.
  - Prices: migration `0019_plan_prices_999.sql` sets Professional R7,499 (was R7,500) and Business R14,999 (was
    R15,000); Essential stays R2,999. Only the old placeholder values are changed. Applied to dev on 2026-12-15.
  - Test-only: the unit tests' IntersectionObserver stand-in now reports asynchronously like a browser (Motion's
    `useInView({ once })` broke on the synchronous one).
  - E2E: `E2E_BROWSER_CHANNEL=chrome` (or `msedge`) runs the journeys in the installed, signed browser. On
    2026-12-15 Windows app control started blocking Playwright's downloaded Chrome ("An Application Control policy
    has blocked this file"); it was not bypassed.
- **Step 7: security review (2026-12-15).** A read-only reviewer reviewed the whole codebase with the
  `saas-security-reviewer` brief (that agent isn't loaded in this session, so a general agent ran its exact
  rules and report format). **No high findings** (exit gate met). Each finding was checked against the code before
  fixing.
  - Fixed (branch `fix/m9-security-review`):
    - **M1 (T13/T3):** a signed-in non-admin calling a platform route in a loop wrote one permanent
      `security.platform_access_denied` audit row per call (about 170k a day per account). Now capped at 20 per
      user per 10 minutes, like tenant mismatches; calls are still refused. Test in `rate-limit.test.ts`.
    - **M2 (T18):** the E2E fence only checked `NODE_ENV`, so a local `.env` with staging/production keys and
      `NODE_ENV=development` would have been accepted (creating test accounts, a platform-admin grant, and
      swallowing that environment's due alerts). Now fail-closed: `E2E_SUPABASE_PROJECT_REF` must name the dev
      project and every Supabase and database URL must belong to it (`scripts/e2e/dev-project-guard.ts`, 5
      tests). Owen adds that one line to his local `.env`.
    - **L3 (T10):** two sanitiser test files were excused from gitleaks as whole files; now only their five exact
      fake-secret lines are (each has only ever had one version, so the history scan is still covered).
    - **L4:** the gitleaks image is pinned by digest, not just its tag.
    - **L5 (T13):** `/health/ready` (public, unthrottled) reuses its answer for 2 s and shares one run between
      concurrent calls, so a flood can't tie up the database pool.
  - Fixed afterwards, when Owen asked Claude to decide the rest:
    - **L1 (T3, defence in depth):** migration 0020 adds role guards in the database for member changes,
      invitations and company settings, matching `packages/shared/src/roles.ts`: only company admins change
      members or company settings; HR managers invite or revoke only line managers and employees, and only when
      the company allows it; the last active admin can't be removed. They apply to the API's `app_api` role only,
      so the owner-run privileged functions are unaffected. Errors map to FORBIDDEN / LAST_ADMIN.
      Tests in `rls.int.test.ts`.
    - **L2 (T8):** PDFs are now read one page at a time, giving Node's timers a turn between pages, and the
      worker's timeout aborts the parse. Before, pdf.js parsed in one unbroken chain, so the timeout couldn't
      even fire until it finished. Tests in `knowledge-ingestion.test.ts`, including a 150-page file stopped
      mid-parse.
  - Open questions from the review: decided by Claude at Owen's request, recorded in `docs/decisions-for-owen.md`
    section F (public sign-up off, which Owen switches in the dashboard; `trust proxy` stays at 1; retention 3
    years for HR requests and audit events, purge built in M10; the 2 h upload links accepted; cross-border AI
    processing allowed for the pilot on stated terms). Retention and cross-border still need the POPIA review.
