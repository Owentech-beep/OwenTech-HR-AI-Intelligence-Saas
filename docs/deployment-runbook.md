# Deployment runbook (staging)

Status: **M10 (2026-12-18): deploy, rollback and restore all tried on staging, with timings below.** Incidents:
`docs/incident-runbook.md`. Plan:
`docs/plans/m10-staging.md`. There is no production deployment yet: production needs Owen's approval **and** the
POPIA/contract review (`docs/decisions-for-owen.md` D).

## 1. What runs where

| Piece                 | Where                                        | Notes                                                                                 |
| --------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------- |
| API                   | Render web service `owentech-hr-api-staging` | Free plan until the first customer; also runs the background work (RUN_WORKER_IN_API) |
| Worker                | inside the API on the free tier              | `tier: "paid"` in `deploy/staging.json` makes it a separate `0.5c-512mb` service      |
| Web app               | Render static site `owentech-hr-web-staging` | Security headers and the page rewrite come from `render.yaml`                         |
| Database, Auth, files | Supabase project for staging, `eu-west-1`    | Separate from dev; synthetic data only                                                |
| Incident alerts       | n8n Cloud (trial) → email to Owen            | After the trial, alerts dead-letter and show on the Platform page                     |
| Uptime                | UptimeRobot (free) on `/api/v1/health/ready` | Every 5 minutes; checks the database too, and keeps the free API awake                |

`render.yaml` is generated: change `deploy/staging.json` (or `apps/web/src/securityHeaders.ts`) and run
`npm run render:blueprint`. Never edit `render.yaml` by hand; a test fails if it drifts.

## 2. Secrets: names and where each one goes

Values are pasted into the dashboards only: never into chat, files or commits.

**Before adding any secret, restrict the `staging` environment to `main`** (security review, M10 step 4):
GitHub → Settings → Environments → New environment `staging` → **Deployment branches and tags** → **Selected
branches and tags** → add `main`. Without this, a workflow on any branch could name `environment: staging` and
read the owner database login. Check it afterwards:

```bash
gh api repos/Owentech-beep/OwenTech-HR-AI-Intelligence-Saas/environments/staging --jq '.deployment_branch_policy'
```

It must not be `null`.

**This repository is public, and so are its Actions logs.** The workflows print only commit hashes, HTTP status
codes, versions, table names and row counts; never paste a secret into a workflow input.

**GitHub → Settings → Environments → `staging` → Environment secrets** (used only by the manual staging workflows):

| Name                                | What it is                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STAGING_DATABASE_URL`              | The staging project's **owner** connection, **Session pooler** string (Supabase → Connect → Session pooler; user `postgres.<ref>`, port 5432). GitHub's runners have no IPv6, so the direct host fails. |
| `RENDER_DEPLOY_HOOK_API`            | Render → API service → Settings → Deploy Hook                                                                                                                                                           |
| `RENDER_DEPLOY_HOOK_WEB`            | Render → web static site → Settings → Deploy Hook                                                                                                                                                       |
| `RENDER_DEPLOY_HOOK_WORKER`         | Only on the paid tier: Render → worker service → Settings → Deploy Hook                                                                                                                                 |
| `STAGING_SUPABASE_SERVICE_ROLE_KEY` | Staging project → Settings → API keys → secret (service role) key. Only for **E2E journeys (staging)** (§7).                                                                                            |

**Render (asked once when the Blueprint is created; later under each service → Environment):**

| Name                                                    | Service                      | What it is                                                                                                                         |
| ------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                          | API (and worker on paid)     | The restricted `app_api_login` connection (migration 0007), **Transaction pooler** string. Never the owner (`postgres`) login.     |
| `SUPABASE_SERVICE_ROLE_KEY`                             | API (and worker on paid)     | Staging project → Settings → API keys                                                                                              |
| `VOYAGE_API_KEY`                                        | API (and worker on paid)     | Voyage free key                                                                                                                    |
| `ANTHROPIC_API_KEY`                                     | API                          | Leave empty until there is credit: the assistant then shows "not available yet"                                                    |
| `N8N_INCIDENT_WEBHOOK_URL`, `N8N_WEBHOOK_SHARED_SECRET` | API on free (worker on paid) | From the n8n workflow (`n8n/README.md`); the secret is at least 32 characters. Required: the worker refuses to start without them. |
| `EMAIL_PROVIDER_API_KEY`, `EMAIL_FROM`                  | API on free (worker on paid) | Leave empty until Resend is set up at launch: HR request emails are then skipped                                                   |
| `VITE_SUPABASE_ANON_KEY`                                | web                          | Staging project's publishable (anon) key                                                                                           |

Public values (URLs, `NODE_ENV=staging`, `RUN_WORKER_IN_API`, Node version) are already in `render.yaml`.

## 3. Deploy

1. Merge the pull request on GitHub and wait for CI on `main` to pass.
2. GitHub → **Actions → Deploy staging → Run workflow** (leave "commit" empty for the latest `main`).
3. The workflow checks the commit, migrates the staging database, deploys the API and web app on Render, waits
   until both report the new commit, and runs `npm run smoke -- staging`. The run's summary shows the commit.

The free API sleeps after 15 idle minutes and takes about a minute to wake; the workflow and the smoke tests
wait for it.

## 4. Roll back

Migrations are forward-only and additive, so older code keeps working on the newer database.

- **Quickest:** GitHub → Actions → Deploy staging → Run workflow, with **commit** = the last good commit on `main`
  (from an earlier run's summary). It migrates nothing new, deploys that commit and runs the smoke tests.
  Works for commits from M10 step 3 onwards (older commits lack the deploy tooling).
- **If GitHub is unavailable:** Render → service → Events → pick the previous deploy → Rollback. Do both the API
  and the web app.

**Tried on staging (M10 step 6, 2026-12-18):** deploy `a5d386a` (run 50305770635, 1 min 33 s), roll back to
`f6c68a0` (run 50306074984, **1 min 28 s** until the smoke tests passed on the old commit), deploy `a5d386a`
again (run 50306384417, 1 min 50 s). `/health/live` reported the expected commit after each step.

## 5. Backup and restore

- **Staging (free Supabase):** no downloadable daily backups. GitHub → Actions → **Restore drill (staging)** →
  Run workflow dumps staging's data, restores it into a throwaway database inside the run and compares the row
  count of every table. The copy is deleted with the run; nothing is uploaded.
- **Production (later, Supabase Pro):** daily backups kept 7 days, optionally point-in-time recovery; restoring
  is done from the Supabase dashboard into a new project, then `DATABASE_URL` is switched. Written out before
  production.

**Last drill: passed, 2026-12-18** (run 50295739068): dump and restore 15 s, every table's row count equal,
whole run 1 min 48 s.

## 6. If the staging database is paused

Free Supabase projects pause after a week without activity. Supabase dashboard → the staging project →
**Restore project**, wait for it to come up, then re-run the smoke tests (`npm run smoke -- staging`).

## 7. Browser journeys on staging

GitHub → Actions → **E2E journeys (staging)** → Run workflow (about 10 minutes; needs
`STAGING_SUPABASE_SERVICE_ROLE_KEY`). In a real browser against the deployed site: an admin uploads a policy and
it is embedded with the real Voyage model, test search finds it, an invited employee joins, the assistant answers
(or says it isn't available while there is no Claude credit), the employee raises an HR request, HR replies and
resolves it, and the Usage page loads. Every page is checked for security-header (CSP) errors and with axe.

It uses one permanent synthetic company, "E2E Protea (synthetic)", with `@example.com` accounts, and removes
everything a run creates at the end (audit rows stay, by design). It refuses to run anywhere but this workflow, or
against any project but staging's. Run it after a deploy that changes sign-in, documents, requests or headers.
