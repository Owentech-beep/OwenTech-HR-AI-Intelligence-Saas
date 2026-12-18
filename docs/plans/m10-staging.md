# M10 plan: staging deployment and pilot readiness

Status: **approved by Owen (2026-12-17), all recommendations accepted, including the §4.9 purge rules.** Branch `feat/m10-staging` (from `feat/m9-hardening` at `ea2123b`,
because PR #17 isn't merged yet; it moves onto `main` once it is).

Sources: `docs/implementation-roadmap.md` M10; Technical Spec §2 (stack), §13 (jobs), §14 (observability), §15
(env vars), §17 (CI/CD), §18 (technical readiness); ADR-002, ADR-007, ADR-011; `docs/decisions-for-owen.md` B, D
and F; M8 plan §5 (outside uptime check) and §13.3–13.4 (n8n hosting, alert email); M9 plan §9 (p95 measured on
staging).

## Scope verdict: in milestone M10

No new product features. M10 puts the app on the internet in a **staging** environment with synthetic data
only, proves it can be deployed, watched, rolled back and restored, and writes the runbooks. It also builds the
two purges decided in F3 (HR requests and audit events after 3 years), because they must exist before real data
does.

**Out of scope:** production (needs Owen's approval **and** the POPIA/contract review in section D), real
employee data, custom domains, billing, Phase 2+ modules, the company-cancellation purge (built before the
first paying customer, with offboarding).

## 1. What we're building, in plain words

- **Three services on Render:** the API (a web service), the worker (a background worker) and the web app
  (a static site). All three are described in one `render.yaml` file in the repo (Render calls this a
  Blueprint), so the setup is reviewable and repeatable instead of clicked together by hand.
- **A separate Supabase project for staging** (recommended, see question 2), so tests on staging can't touch
  your dev data and the other way round.
- **A "Deploy staging" button in GitHub Actions.** It runs the database migrations against staging and then
  tells Render to deploy that exact commit. The database owner password stays in GitHub's secret store, never
  on Render, where the running API could reach it.
- **Watching it:** Render's health check restarts a stuck API; a free outside uptime monitor emails you if
  staging is down (the case the app can't report itself, M8 §5); incident alerts go through n8n.
- **Runbooks:** how to deploy, roll back, restore a backup and handle an incident, each tried at least once on
  staging.

## 2. User stories

1. As Owen, I can deploy any commit that passed CI to staging with one click, and see which commit is live.
2. As Owen, if a staging deploy is bad, I can roll back to the previous version in under 5 minutes by following
   the runbook.
3. As Owen, I'm emailed when staging is down or when the app records an incident, without looking at dashboards.
4. As Owen, I know a backup can actually be restored, because it was tried, and how long it took.
5. As a pilot company (later), my staff's HR requests and the audit trail are deleted 3 years after they are
   closed/written, as the retention decision (F3) says.
6. As OwenTech, the staging web app sends the same security headers (CSP and others) that M9 tested locally.

## 3. Acceptance criteria (exit gate)

- **Deploy:** the "Deploy staging" workflow migrates staging and deploys the API, worker and web app; the live
  commit is shown by `/api/v1/health/live` (version field) and in Render.
- **Refuses production:** the deploy workflow and the migration, seed and E2E scripts refuse any target that is
  not the staging (or dev) project ref, as M9's E2E fence does (fail closed). Tested.
- **Smoke tests pass on staging** (`npm run smoke -- staging`): health live/ready, web pages load, every
  security header present and equal to `securityHeaders.ts`, CORS allows only the staging web origin, unknown
  routes return the standard error shape with no stack trace.
- **Browser journeys pass on staging:** the M9 Playwright journeys 1–5 run once against staging with the fakes
  switched off where the keys exist (see §6), using a synthetic `Staging Protea (synthetic)` company.
- **Incident simulation:** `npm run simulate:incident -- staging` delivers the alert email through n8n, **or**
  (if n8n is switched off) the alert is shown as dead-lettered on the Platform page (roadmap M8 exit).
- **Rollback tried:** one harmless change deployed and rolled back with the runbook steps; time recorded.
- **Restore tried:** a backup of staging restored into a throwaway database and checked by row counts; time
  recorded.
- **Purges:** HR requests closed more than 36 months ago (with their comments and linked conversations) and
  audit events older than 36 months are deleted by the nightly worker job, in batches, counted in the audit
  log; database tests prove the age limits, that nothing younger is touched, and that the API role still can't
  delete audit rows.
- **Uptime monitor** emails Owen within 5 minutes of the staging API going down (tried by suspending it).
- **Latency measured** (not a gate): p50/p95 of the main read endpoints on staging recorded in this plan, as a
  baseline for the pilot load agreed later.
- **Runbooks written:** `docs/deployment-runbook.md`, `docs/incident-runbook.md` (backup and restore inside the
  deployment runbook).

## 4. Decisions needed (Owen) — recommendation first

1. **Hosting (ADR-011): all three services on Render**, web as a Render static site (free). One dashboard, one
   `render.yaml`, and Render static sites support the custom headers and the "send every page to index.html"
   rule we need. Vercel would also work but adds a second account and config format for no gain now.
   API and worker on Render's smallest paid instance, plan `0.5c-512mb` (US$7 a month each on Render's pricing
   page, 2026-12-17): the
   free web instance sleeps after 15 minutes idle and takes about a minute to wake, which breaks uptime checks
   and the journeys, and background workers have no free option. **Total about US$14 a month while staging
   runs.** You can suspend both between test sessions to stop most of the cost.
2. **Staging database: a new, separate Supabase project** (free tier; your account then has 2 projects, the
   free limit, so production will need the Pro plan anyway). Alternative: reuse the dev project as staging
   (ADR-002 allows it until M9). Separate is safer: smoke tests and journeys on staging can't disturb dev, and
   it rehearses exactly what production setup will be. Same region as dev: `eu-west-1` (Ireland).
3. **Render region: whichever is closest to the Supabase region** (the API talks to the database on every
   request; that distance matters more than the distance to users). Tell me the dev project's region
   (Supabase dashboard → Project Settings → General) and I'll match it, likely Frankfurt.
4. **n8n for staging: n8n Cloud's free trial** (14 days, check at sign-up) for the incident check, with
   the alert email sent through n8n's Gmail connection to your inbox, so no Resend or domain is needed yet. After
   the trial, keep the webhook settings as they are: the worker refuses to start in staging without them (M8),
   and deliveries to the expired trial fail, dead-letter and show on the Platform page (allowed by the M8 exit).
   Choose paid n8n Cloud or self-hosting at launch.
5. **Uptime monitor: a free external monitor** (e.g. UptimeRobot) on `/health/live` every 5 minutes, emailing
   you. Sentry (spec §2): **defer to the pilot**; Render keeps the structured logs, and the incident outbox
   covers the app errors that matter. Adding Sentry later is a small change.
6. **Deploy trigger: manual "Deploy staging" workflow in GitHub Actions** (recommended) rather than Render's
   auto-deploy on every merge. Migrations must run before the new code starts, and doing them from Actions keeps
   the owner password off Render.
7. **Backup and restore test:** a manual "Restore drill" workflow in GitHub Actions dumps the staging database
   (synthetic data only) and restores it into a throwaway Postgres inside the run, then checks row counts. No
   copy is kept: the run's disk is deleted at the end. On Supabase's free tier there are no downloadable daily
   backups, so this logical dump is staging's backup. Production on Supabase Pro adds daily backups (and can add
   point-in-time recovery); the runbook covers both.
8. **AI keys on staging:** Voyage free key (rate-limited, fine for a few documents). Anthropic stays unset
   until you add credit, so the staging assistant shows "not available yet" and the journeys keep the fake
   model for the answer step. The live eval stays the open M9 item.
9. **Purge rules (data deletion, needs your explicit OK):** as F3 says, 36 months after an HR request is
   closed, and 36 months after an audit event is written. Requests that are still open are never purged, however
   old. The purge writes one audit row per run with counts only.

## 5. What you'll need to do (accounts and dashboard steps)

Claude can't create accounts or set secrets. I'll give exact click-by-click steps for each when we get there:

1. Render account (card needed for the Starter instances); connect the GitHub repo.
2. Supabase: create the staging project; turn **off** "Allow new users to sign up" (F1); set the Site URL and
   redirect URL to the staging web address Render gives you.
3. Enter the staging secrets in Render (API and worker) and in GitHub (environment `staging`). The runbook lists
   the **names**; you paste the values in the dashboards, never in chat or files.
4. n8n Cloud trial and its Gmail connection; UptimeRobot (or similar) free account.

## 6. Data model / migrations

- **0021 retention purges** (high risk: data deletion; needs your approval of §4.9):
  - a worker-only function that deletes, in batches, HR requests closed more than 36 months ago with their
    comments and their linked conversations (messages and citations), and returns counts only;
  - a worker-only function that deletes audit events older than 36 months. The "append-only" trigger on
    `audit_events` gets one narrow exception: a delete is allowed only inside that function and only for rows
    older than 36 months. The API role still can't delete or change any audit row (tested).
  - Both run in the worker's existing nightly retention job, configurable by `HR_REQUEST_RETENTION_MONTHS` and
    `AUDIT_RETENTION_MONTHS` (default 36, minimum 36 so a typo can't delete recent records).
- No other schema changes. The staging database gets migrations 0001–0021 through the deploy workflow.

## 7. API, worker and web changes

- `/health/live` also returns the deployed commit (short SHA from Render's environment; no other details).
- `NODE_ENV=staging` already exists; check each `staging` branch in the config (https only, alert config
  required, logs) and add tests where missing.
- Web: the static site's headers in `render.yaml` are generated from `securityHeaders.ts` by a script, and a
  unit test fails if the two differ. The SPA fallback (every unknown path serves `index.html`) is set there too.
- Scripts: `db:migrate`, the seed script and the E2E fence accept an explicit allowed list of project refs
  (dev and staging), never production; seed gets a `--staging` mode that creates only the synthetic company.
- New `npm run smoke -- <env>` (no sign-in, read-only) and a small latency script for the baseline.

## 8. Work split and order

Lead (main session), in this order; each step is its own commit and gets your OK before anything is
deployed:

1. `render.yaml`, header generation and test, SPA fallback, `/health/live` version, config checks.
2. Fence for scripts (allowed project refs), seed `--staging`, smoke script.
3. GitHub Actions: "Deploy staging" and "Restore drill" workflows (manual only, `staging` environment).
4. Migration 0021 and the purge jobs, with database tests (after your OK on §4.9).
5. **With you:** accounts and secrets (§5), first deploy, smoke tests, journeys, incident simulation,
   uptime monitor check.
6. Rollback drill and restore drill; latency baseline.
7. Runbooks, ADR-011 accepted, roadmap and this plan updated with results.

The `saas-security-reviewer` brief reviews the deploy workflows, `render.yaml` and migration 0021 before the
first deploy (secrets exposure, production fence, deletion scope).

## 9. Tests to add

- Unit: header generation matches `securityHeaders.ts`; project-ref fence (dev and staging allowed, anything else
  refused, missing ref refused); `/health/live` version field; staging config rules.
- Database (CI): purge age limits at the boundary (35 vs 37 months), open requests never purged, linked
  conversations removed, counts returned, API role still can't delete audit rows, the exception can't be used
  for recent rows, minimum-36 config guard.
- Staging (manual, recorded here): smoke, journeys, incident simulation, uptime alert, rollback and restore
  drills.

## 10. Risks

- **Cost:** about US$14 a month on Render while the API and worker run; suspend them between sessions.
- **Supabase free projects pause after a week without use;** staging may need waking before a session (the
  runbook says how).
- **The owner password is the strongest staging secret.** It lives only in GitHub's `staging` environment,
  used by the two manual workflows; the running API keeps the restricted `app_api_login` role (0007).
- **Deleting data:** migration 0021 deletes records by design. The 36-month minimum in config, the boundary
  tests and the reviewer pass are the safeguards. Nothing in dev or staging is older than a few weeks, so the
  first real deletions are years away.
- **Free tiers change:** prices and limits above are from memory and must be checked at sign-up.
- Not covered by M10: p95 under the real pilot load (needs the pilot size); Resend and custom domains (launch).

## 11. Questions for Owen

Please answer §4.1–4.9 (a "yes to all recommendations" is fine), plus:

- Which Supabase region is the dev project in? (For §4.3.)
- Which inbox gets uptime and incident emails (`OWENTECH_ALERT_EMAIL`, open since section B)?

## 12. Changes during implementation

- **Step 1 done (2026-12-17): Blueprint, headers, version, https check.**
  - `render.yaml` is generated by `npm run render:blueprint` from `deploy/staging.json` (service names, region,
    public URLs) and `apps/web/src/securityHeaders.ts`; `apps/api/test/render-blueprint.test.ts` fails if the
    committed file is out of date (tried: a hand edit made it fail), if any secret has a value in the file, if
    the owner database login appears, if a server key reaches the web build, or if a service could deploy on its
    own. The config refuses production-looking names, names not ending in `-staging`, plain http and unknown
    regions.
  - Render details checked against its docs (2026-12-17): the US$7 plan's ID is `0.5c-512mb` (there is no
    `starter` ID); `autoDeployTrigger: "off"` (quoted, since some YAML readers turn a bare `off` into false);
    static sites take no region; `NODE_VERSION=24` matches CI; a deploy hook can deploy one commit with `ref=`.
  - Web: deployed (https) builds also send `Strict-Transport-Security: max-age=31536000`; never on localhost.
    On `*.onrender.com` Render replaces it with its own, stronger value (`max-age=315360000; includeSubdomains;
preload`, seen 2026-12-18), so the smoke test accepts an HSTS at least as strong as ours; every other header
    must still match exactly.
  - `/api/v1/health/live` now returns `version`, the first 7 characters of Render's `RENDER_GIT_COMMIT`;
    anything that isn't a git hash is dropped, not echoed.
  - API and worker refuse to start in staging or production unless `APP_URL` and `SUPABASE_URL` are https
    (names in the error, never values).
  - Plan correction: §4.4 said to leave the n8n webhook unset after the trial, but the worker refuses to start in
    staging without it (M8 rule, kept). The settings stay; deliveries dead-letter instead.
  - Still to fill in before the first deploy: `supabaseUrl` (the staging project) and the region, which waits
    for Owen's answer on the dev project's region (Render can't change it later).
  - Checks: format, lint, typecheck clean; unit tests shared 74/74, API 577/577, web 212/212; builds pass.
- **Owen, 2026-12-17: Render's free tier until the first customer** (replaces §4.1's two paid instances for
  now). Render has no free background workers, so on staging the API also runs the background work:
  - `RUN_WORKER_IN_API=true` makes the API start the same document jobs, incident notifier and retention job as
    the worker process (`apps/api/src/worker/start.ts`, now shared by both), with its own database pool and the
    `worker` log label. Any start-up refusal (no Voyage key, no alert settings, unsafe database login) stops the
    API too: staging without its worker would accept uploads it never processes. Refused in production.
  - `deploy/staging.json` has `tier: "free"`: `render.yaml` then has two services (free API with the worker's
    settings, free static web) and no worker service. `tier: "paid"` restores the separate paid worker.
  - Free web services sleep after 15 idle minutes (about a minute to wake); the uptime monitor's 5-minute check
    keeps the API awake, within Render's 750 free hours a month. Jobs wait while it sleeps.
  - Tried locally against dev: the API logged the worker, notifier and retention starting; `/health/live` and
    `/health/ready` answered ok/ready.
  - Region: dev is `eu-west-1` (Ireland); Render has no Irish region, so Frankfurt stays; the staging Supabase
    project goes in `eu-west-1` too.
  - **Before the first customer:** switch to `tier: "paid"` (separate worker), as remembered for Owen.
- **Step 2 done (2026-12-17): project fence, staging bootstrap rule, smoke tests.**
  - `scripts/lib/project-fence.mjs`: `db:migrate` and `dev:bootstrap` now run only on the dev project
    (`E2E_SUPABASE_PROJECT_REF`), the staging project (`deploy/staging.json`) or a localhost database (CI), and
    every Supabase/database URL in use must point at that same one. Anything else, production included, is
    refused even with `NODE_ENV=development`; messages name settings, never values. Tested (9 tests) and tried:
    without `E2E_SUPABASE_PROJECT_REF` in `.env` both scripts now refuse, so **Owen adds that line** (the same one
    M9's E2E fence needs).
  - `dev:bootstrap` on staging accepts only company names ending in "(synthetic)".
  - `npm run smoke -- staging [--expect-version <commit>]`: read-only checks with no sign-in (API alive and on
    the expected commit, database reachable, error envelope without internals, CORS admits only the web app,
    exact security headers, deep links, JavaScript files not swallowed by the page rewrite). It first waits up to
    2 minutes for the free API to wake. Tested against the real API app and a stand-in static host, including
    failing cases (wrong commit, missing header, wrong CORS origin, rewrite swallowing files, API down).
  - Unchanged: the E2E fence stays dev-only; running the journeys against staging is designed in step 5.
  - Checks: format, lint, typecheck clean; unit tests shared 74/74, API 599/599, web 212/212; builds pass.
- **Step 3 done (2026-12-17): "Deploy staging" and "Restore drill" workflows (manual only).**
  - `.github/workflows/deploy-staging.yml`: deploys a commit that is on `main` and passed CI (default: the
    latest; an older one rolls back); refuses while `deploy/staging.json` has placeholders or `render.yaml` is
    stale (`render:blueprint --check --ready`); checks that `STAGING_DATABASE_URL` points at the staging project
    (`scripts/assert-staging-target.mjs`, same fence); migrates; calls Render's deploy hooks with `ref=<commit>`
    (the worker's too on the paid tier); waits up to 25 minutes until the API and the web app both report the
    commit; runs the smoke tests with `--expect-version`.
  - The web app now carries the deployed commit as `<meta name="app-version">` (from Render's
    `RENDER_GIT_COMMIT` at build time; odd values add nothing), and the smoke tests check it. If Render turns
    out not to set that variable for static builds, the first deploy's wait step will show it; fixed then.
  - `.github/workflows/restore-drill.yml`: builds an empty database with staging's schema inside the run (stand-in
    - migrations, seeded rows truncated), `pg_dump --data-only` of staging's `public` schema with Postgres 17
      tools, restores it, compares every table's row count, reports times and size. The dump stays on the run's
      temporary disk; nothing is uploaded.
  - `docs/deployment-runbook.md` (first version): what runs where, every secret's name and where it goes
    (database URLs are Supabase's pooler strings, which work everywhere; GitHub's runners have no IPv6), deploy, roll
    back, restore, waking a paused project.
  - Not tried yet: both workflows need the staging accounts and secrets (step 5). Checked here: both files parse
    as YAML, the version parsing and commit-input checks behave on sample answers, the staging check passes only
    a staging-project URL (tried with a temporary test ref).
- **Step 4 (2026-12-17): records retention (migration 0021, policy 0010) and the security review.**
  - `app.purge_expired_hr_requests(months, batch)`: deletes requests **closed** more than N months ago (oldest
    first, in batches, skipping locked rows) with their comments; one count-only `requests.expired` audit row per
    company. Requests that aren't closed are never touched, however old.
  - Change from §6: the linked conversation isn't deleted by this function. Deleting the request releases it, and
    the M9 conversation retention (0018, 12 months of inactivity) removes it; the records job runs 30 s after
    start, before the conversation job's 60 s, so both happen in the same round. This reuses tested code instead
    of a second copy of the conversation deletion. Tested: the released conversation is gone after the M9 run.
  - `app.purge_expired_audit_events(months, batch)`: deletes audit events older than N months (company and
    platform-wide); one count-only `audit.events_expired` row per company. The `audit_events` trigger now allows
    one kind of DELETE: with the transaction-local flag only this function sets, and only for rows older than
    36 months, checked in the trigger itself. UPDATE is still always refused; no role gained a privilege.
  - Both functions refuse months outside 36..120 (22023), as do the config (`HR_REQUEST_RETENTION_MONTHS`,
    `AUDIT_RETENTION_MONTHS`, default 36) and the job. Execute: `app_worker` only.
  - `apps/api/src/retention/records.ts` (new job; the M9 job's daily loop moved to `schedule.ts`, behaviour
    unchanged) and `PgRecordsRetentionStore`; started by `worker/start.ts`, so also inside the free API.
  - Tests: unit 6 (records job) + 1 (config); database 9 (`records-retention.int.test.ts`): 37 months deleted
    and 35 kept, open requests kept, counts and audit rows, released conversation removed, the trigger refuses
    deletes without the flag, rows under 36 months even with the flag, every update, and the API role (42501);
    months range-checked; only `app_worker` may execute.
  - Applied to dev on 2026-12-17 (additive: two indexes, two functions, the narrower trigger function).
  - **Security review** (reviewer brief, done in the main session: read-only checks of 0021, policy 0010, both
    workflows, `render.yaml`, the fence scripts):
    - High: none.
    - Medium (fixed in the runbook, Owen applies it): the `staging` GitHub environment must be restricted to the
      `main` branch before secrets are added; otherwise a workflow on any branch could use the `staging`
      environment and read the owner database login. Runbook §2 has the steps and a check command.
    - Low (accepted): the repository is **public**, so Actions logs are public: the workflows print only
      commits, HTTP codes, versions, table names and row counts, and a failed database connection may show the
      pooler host and the project ref (both already public in `deploy/staging.json`). Actions are pinned by tag,
      as in CI. The two new indexes are created without CONCURRENTLY (small tables; seconds at most).
    - Checked clean: functions are SECURITY DEFINER with an empty search_path, owned by `postgres` (BYPASSRLS
      on Supabase and in the CI stand-in, as for 0018); `service_role`, `anon` and `authenticated` have no table
      access, so they can't use the trigger exception; the API role has no DELETE on `audit_events`;
      `render.yaml` holds no secret values and never the owner login; workflow inputs are validated and passed
      through environment variables (no script injection); permissions are read-only; nothing is uploaded.
    - Open question for Owen: the repository is public, while section A of `decisions-for-owen.md` asked for a
      private one. Intended?
- **Step 5 (2026-12-17, with Owen): accounts and first deploy.**
  - GitHub environment `staging` created, deployments limited to the `main` branch (security review, step 4);
    checked with the runbook's `gh api` command.
  - Supabase staging project created by Owen (`eu-west-1`, free, sign-ups off), ref `ahzjzdgtvqqggxidfcpy`;
    `deploy/staging.json` and `render.yaml` filled in; `render:blueprint --check --ready` passes.
- **Step 5 continued (2026-12-18, with Owen): staging live.**
  - First successful "Deploy staging" run on `f6c68a0`: 31 migrations applied, API and web report the commit,
    smoke tests 9/9. On the way: the API's `DATABASE_URL` moved to `app_api_login` on the transaction pooler
    (the API refuses to start as the owner), and the n8n webhook URL and shared secret were added on Render
    (the worker refuses to start without them in staging).
  - Render replaces HSTS on `*.onrender.com` with a stronger value; the smoke test accepts a stronger HSTS and
    still fails a weaker or missing one (PR #26).
  - Still open in step 5: browser journeys on staging, incident simulation, uptime monitor.
- **Step 6 (2026-12-18): drills and baseline.**
  - **Restore drill: passed** on the first run (Actions run 50295739068, commit `f6c68a0`): staging dumped and
    restored into a throwaway Postgres 17 in 15 s, every table's row count equal; whole run 1 min 48 s.
    Staging holds only reference rows so far, so the time will grow with data; the mechanics are proven.
  - **Latency baseline** (`npm run latency -- staging`, new: read-only, no sign-in; 30 calls per endpoint after
    3 warm-up calls, one after another, measured from Owen's machine to Render Frankfurt, free
    instance, awake):

    | Endpoint                                    | p50 ms | p95 ms | max ms |
    | ------------------------------------------- | -----: | -----: | -----: |
    | `/health/live` (API only)                   |    306 |    619 |    923 |
    | `/health/ready` (API + database round trip) |    307 |    417 |    475 |
    | `/me` without a token (auth refusal path)   |    309 |    449 |    729 |
    | Web app page (static, Render CDN)           |    103 |    198 |    235 |

    Most of the ~300 ms is the network distance to Frankfurt; the database round trip adds almost nothing.
    Signed-in endpoints are timed with the journeys on staging. A sleeping free instance takes about a minute
    to answer its first call (not timed here).

  - New manual workflow "Simulate incident (staging)" (`.github/workflows/simulate-incident.yml`): records one
    synthetic incident through `app.record_incident` with the staging secret already in the `staging`
    environment, wakes the API first (its worker delivers the alert), and watches the outbox until the alert is
    sent or dead-lettered. Nothing new is stored on anyone's machine.
  - **Incident simulation: alert delivered** (Actions run 50305465935, after PR #27): a `provider` simulation was
    recorded on staging and its worker delivered it to n8n on the first attempt (`sent`, allowlist check pass).
  - **Rollback drill: passed.** Deploy `a5d386a` 1 min 33 s; roll back to `f6c68a0` **1 min 28 s** (run
    50306074984, smoke tests green on the old commit); forward again 1 min 50 s. `/health/live` showed the
    expected commit each time. Recorded in `docs/deployment-runbook.md` §4.
- **Step 7 (2026-12-18): runbooks.** `docs/incident-runbook.md` (new): how alerts reach Owen, first five minutes,
  every incident type from migration 0017 with what to do, API or database down, possible attack (POPIA
  breach-notice steps to be finished with the contract review), alerts not arriving, closing an incident.
  `docs/deployment-runbook.md` updated with the drill timings and the uptime monitor.
- **Step 5, browser journeys on staging (2026-12-18, Owen chose option A).** `tests/e2e-staging` + workflow
  **E2E journeys (staging)** (manual, `staging` environment, one new secret `STAGING_SUPABASE_SERVICE_ROLE_KEY`).
  The M9 journeys adapted to staging: real Voyage embeddings and test search; the assistant step checks the
  "isn't available yet" notice while staging has no Claude key, and a cited answer once it has; HR requests
  are raised from the form instead of from an abstained answer. Invitations are created directly with a one-time
  link: the invite endpoint would email `@example.com` from the staging project, and bounces count against its
  email sending. Fence: `assertStagingProject` (E2E_TARGET=staging, GitHub Actions only, every URL on the
  staging ref, dev ref not set), unit-tested. Public logs: no traces or screenshots, links never printed.
  **Follow-up at launch:** once Resend is set up on staging, HR request emails to `@example.com` accounts would
  bounce; switch the staging test accounts to Resend's test inbox first.
  - **First run: 8/8 passed** (Actions run 50312738598, 1.1 min of tests after merge of PR #28): upload and real
    embedding, test search, invitation, assistant "not available yet" notice (no Claude key on staging), HR
    request raised, replied to and resolved, Usage page; no CSP violations, no serious accessibility findings;
    run data removed afterwards.
- **M10 exit gate met (2026-12-18).** Smoke tests and incident simulation pass on staging; runbooks written;
  rollback and restore tried; uptime monitor sends DOWN and UP emails (tested by pausing the staging API).
