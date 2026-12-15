-- CI ONLY: the few Supabase pieces our migrations rely on, for a throwaway pgvector/pgvector:pg17 container
-- (M9 plan §4 item 2). Run once as the container's superuser (`supabase_admin`) before `npm run db:migrate`.
-- Never run this against the dev, staging or production Supabase projects: they already have the real thing.
--
-- What it reproduces (role attributes read from the dev project on 2026-12-15: Postgres 17, pgvector 0.8):
--   * `postgres` as on Supabase: NOT a superuser, but BYPASSRLS and CREATEROLE. It seeds test data as the owner;
--     the security checks switch to the restricted roles (app_api, app_worker), which can never bypass RLS.
--   * The browser-facing roles `anon`, `authenticated` and `service_role`, with Supabase's default grants on
--     new objects in `public`. Our migrations must revoke those, and rls.int.test.ts checks that they did.
--   * `auth.users` with the columns our functions and tests use.
--   * pgvector installed in the `extensions` schema (migration 0009's `create extension if not exists` then
--     finds it).
-- Storage is not reproduced: migration 0012 skips the bucket when `storage.buckets` doesn't exist.

\set ON_ERROR_STOP on

-- The owner role our migrations and integration tests connect as. The password is a CI-only throwaway for a
-- container that lives for one job.
create role postgres login createrole nosuperuser bypassrls password 'ci-only-not-a-secret';
alter database postgres owner to postgres;
alter schema public owner to postgres;

-- Supabase's API roles (they can't log in here; nothing in CI connects as them).
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant anon, authenticated, service_role to postgres with admin option;

-- Supabase's default privileges: everything new in public is granted to the API roles unless revoked.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;

-- auth.users: only the columns OwenTech reads or the tests write.
create schema auth authorization postgres;
create table auth.users (
  id                 uuid primary key,
  email              text,
  aud                text,
  role               text,
  email_confirmed_at timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
alter table auth.users owner to postgres;

-- pgvector in the extensions schema, as on Supabase.
create schema extensions;
grant usage on schema extensions to postgres, anon, authenticated, service_role;
create extension vector with schema extensions;
