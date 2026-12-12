-- 0001 Roles and tenant-context helpers (M2, ADR-004).
--
-- app_api is the runtime role for every user-driven query. It cannot log in; the API connects with the
-- DATABASE_URL role and runs `SET LOCAL ROLE app_api` at the start of each transaction, then sets
-- app.company_id / app.user_id with set_config(..., true). app_api is NOT a table owner and has no
-- BYPASSRLS, so Row Level Security always applies to it.
--
-- Safe to re-run: every statement is create-if-missing or idempotent.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_api') then
    create role app_api nologin noinherit nobypassrls nocreatedb nocreaterole;
  end if;
end
$$;

-- Let the connecting (migration/API) role switch into app_api with SET ROLE.
do $$
begin
  execute format('grant app_api to %I', current_user);
end
$$;

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to app_api;
grant usage on schema public to app_api;

-- Tenant context. Both read the transaction-local setting and return NULL when it is unset or empty,
-- so policies of the form `company_id = app.current_company_id()` match nothing (fail closed).
create or replace function app.current_company_id() returns uuid
  language sql stable
  set search_path = ''
as $$
  select nullif(current_setting('app.company_id', true), '')::uuid
$$;

create or replace function app.current_user_id() returns uuid
  language sql stable
  set search_path = ''
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

revoke all on function app.current_company_id() from public;
revoke all on function app.current_user_id() from public;
grant execute on function app.current_company_id() to app_api;
grant execute on function app.current_user_id() to app_api;

-- Generic updated_at trigger.
create or replace function app.touch_updated_at() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;
