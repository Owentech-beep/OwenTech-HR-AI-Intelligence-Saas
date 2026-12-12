-- M2 grants and Row Level Security (ADR-004, multi-tenant-security skill).
--
-- Rules:
--   * RLS is ENABLED and FORCED on every table, so even the table owner is subject to it unless it holds
--     BYPASSRLS (only the migration/owner role does; app_api never does).
--   * Tenant policies are keyed on app.current_company_id(); NULL (unset) matches nothing → fail closed.
--   * No policy gives app_api access to another company's rows. Cross-company needs (own memberships,
--     invitation accept, platform owner) go through the audited SECURITY DEFINER functions in 0005.
--   * Supabase's PostgREST roles (anon, authenticated, service_role) get no table access: the browser never
--     queries these tables directly, and the service-role key is used only for the Auth Admin API.
--   * Grants are minimal and column-scoped for updates (e.g. app_api can never change companies.status).
-- Safe to re-run: revoke/grant are idempotent; policies are dropped and recreated (no data is touched).

-- ── Lock down defaults ───────────────────────────────────────────────────────

revoke all on table
  public.companies, public.user_profiles, public.company_memberships, public.company_invitations,
  public.platform_admins, public.audit_events, public.plan_catalog, public.tenant_subscriptions
from public, anon, authenticated, service_role;

alter table public.companies            enable row level security;
alter table public.companies            force row level security;
alter table public.user_profiles        enable row level security;
alter table public.user_profiles        force row level security;
alter table public.company_memberships  enable row level security;
alter table public.company_memberships  force row level security;
alter table public.company_invitations  enable row level security;
alter table public.company_invitations  force row level security;
alter table public.platform_admins      enable row level security;
alter table public.platform_admins      force row level security;
alter table public.audit_events         enable row level security;
alter table public.audit_events         force row level security;
alter table public.plan_catalog         enable row level security;
alter table public.plan_catalog         force row level security;
alter table public.tenant_subscriptions enable row level security;
alter table public.tenant_subscriptions force row level security;

-- ── companies: read + limited update of the current company only ─────────────

grant select on public.companies to app_api;
grant update (name, timezone, hr_managers_can_invite) on public.companies to app_api;

drop policy if exists companies_tenant_select on public.companies;
create policy companies_tenant_select on public.companies
  for select to app_api using (id = app.current_company_id());

drop policy if exists companies_tenant_update on public.companies;
create policy companies_tenant_update on public.companies
  for update to app_api
  using (id = app.current_company_id())
  with check (id = app.current_company_id());

-- ── user_profiles: own row, or members of the current company ────────────────

grant select on public.user_profiles to app_api;
grant insert (id, email, full_name) on public.user_profiles to app_api;
grant update (email, full_name) on public.user_profiles to app_api;

drop policy if exists user_profiles_select on public.user_profiles;
create policy user_profiles_select on public.user_profiles
  for select to app_api using (
    id = app.current_user_id()
    or exists (
      select 1 from public.company_memberships m
      where m.user_id = user_profiles.id and m.company_id = app.current_company_id()
    )
  );

drop policy if exists user_profiles_insert_own on public.user_profiles;
create policy user_profiles_insert_own on public.user_profiles
  for insert to app_api with check (id = app.current_user_id());

drop policy if exists user_profiles_update_own on public.user_profiles;
create policy user_profiles_update_own on public.user_profiles
  for update to app_api
  using (id = app.current_user_id())
  with check (id = app.current_user_id());

-- ── company_memberships: current company only; role/status updates only ─────
-- New memberships are created only by app.accept_invitation().

grant select on public.company_memberships to app_api;
grant update (role, status) on public.company_memberships to app_api;

drop policy if exists company_memberships_tenant_select on public.company_memberships;
create policy company_memberships_tenant_select on public.company_memberships
  for select to app_api using (company_id = app.current_company_id());

drop policy if exists company_memberships_tenant_update on public.company_memberships;
create policy company_memberships_tenant_update on public.company_memberships
  for update to app_api
  using (company_id = app.current_company_id())
  with check (company_id = app.current_company_id());

-- ── company_invitations: current company only ────────────────────────────────

grant select on public.company_invitations to app_api;
grant insert (company_id, email, role, status, invited_by, expires_at, last_sent_at)
  on public.company_invitations to app_api;
grant update (role, status, invited_by, expires_at, last_sent_at, revoked_at)
  on public.company_invitations to app_api;

drop policy if exists company_invitations_tenant_select on public.company_invitations;
create policy company_invitations_tenant_select on public.company_invitations
  for select to app_api using (company_id = app.current_company_id());

drop policy if exists company_invitations_tenant_insert on public.company_invitations;
create policy company_invitations_tenant_insert on public.company_invitations
  for insert to app_api with check (company_id = app.current_company_id() and status = 'pending');

drop policy if exists company_invitations_tenant_update on public.company_invitations;
create policy company_invitations_tenant_update on public.company_invitations
  for update to app_api
  using (company_id = app.current_company_id())
  with check (company_id = app.current_company_id() and status in ('pending', 'revoked'));

-- ── platform_admins: a user may see only whether THEY are a platform admin ───

grant select on public.platform_admins to app_api;

drop policy if exists platform_admins_self_select on public.platform_admins;
create policy platform_admins_self_select on public.platform_admins
  for select to app_api using (user_id = app.current_user_id());

-- ── audit_events: append-only; read current company only ─────────────────────

grant select, insert on public.audit_events to app_api;

drop policy if exists audit_events_tenant_select on public.audit_events;
create policy audit_events_tenant_select on public.audit_events
  for select to app_api using (company_id = app.current_company_id());

-- Insert for the current company, or a platform-wide (null company) security event; the actor must be the
-- caller set by the API.
drop policy if exists audit_events_insert on public.audit_events;
create policy audit_events_insert on public.audit_events
  for insert to app_api with check (
    (company_id is null or company_id = app.current_company_id())
    and actor_user_id = app.current_user_id()
  );

-- ── plan_catalog: public price list, read-only ───────────────────────────────

grant select on public.plan_catalog to app_api;

drop policy if exists plan_catalog_read on public.plan_catalog;
create policy plan_catalog_read on public.plan_catalog for select to app_api using (true);

-- ── tenant_subscriptions: read current company only (writes come in M7) ──────

grant select on public.tenant_subscriptions to app_api;

drop policy if exists tenant_subscriptions_tenant_select on public.tenant_subscriptions;
create policy tenant_subscriptions_tenant_select on public.tenant_subscriptions
  for select to app_api using (company_id = app.current_company_id());
