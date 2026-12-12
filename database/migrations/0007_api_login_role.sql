-- 0007 Dedicated login role for the running API (security review M2, ADR-004).
--
-- Why: the API used to connect as `postgres`, which owns the tables and has BYPASSRLS. Every query does
-- switch to app_api first (src/db/scoped.ts), but one missed wrapper or an injected `reset role` would
-- have seen every company's data. app_api_login can do nothing except become app_api:
--   * NOINHERIT: it does not get app_api's table privileges by itself, so a query that skips
--     `SET LOCAL ROLE app_api` fails with "permission denied" instead of running.
--   * NOBYPASSRLS, not a superuser, owns nothing.
--
-- It is created WITHOUT login and WITHOUT a password, so no secret is ever stored in git. To switch the API
-- over (dev now; staging/production at setup), Owen runs in the Supabase SQL editor:
--     alter role app_api_login with login password '<long random password>';
-- then points the API's DATABASE_URL at it (pooler user `app_api_login.<project-ref>`) and keeps the
-- `postgres` connection string in MIGRATION_DATABASE_URL for migrations and integration tests.
--
-- Safe to re-run: create-if-missing and idempotent grants. Does not change an existing role's password/login.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_api_login') then
    create role app_api_login nologin noinherit nobypassrls nosuperuser nocreatedb nocreaterole noreplication;
  end if;
end
$$;

-- If the role already existed with dangerous attributes, stop rather than grant it anything.
do $$
begin
  if exists (
    select 1 from pg_roles
    where rolname = 'app_api_login'
      and (rolsuper or rolbypassrls or rolinherit or rolcreaterole or rolcreatedb or rolreplication)
  ) then
    raise exception 'app_api_login exists with unsafe attributes; fix the role by hand, then re-run';
  end if;
end
$$;

grant app_api to app_api_login;

-- Read-only health query (`select 1`) needs nothing; startup checks read pg_roles, which is public.
-- Nothing else is granted to app_api_login directly.
