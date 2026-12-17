-- 0020 Role guards for the tenancy tables (security review L1, 2026-12-15; ADR-004 defence in depth).
--
-- Row level security already keeps every API write inside the caller's own company. What it did not check is the
-- caller's ROLE: who may change members, which roles an HR manager may invite or revoke, and who may edit
-- company settings were enforced only in the API service (packages/shared/src/roles.ts). A bug in a route or
-- service could therefore have let an employee promote themselves. These triggers repeat those rules in the
-- database, the way HR requests already do (0015).
--
-- They apply only to statements run as app_api (the API's RLS-bound role). The audited SECURITY DEFINER
-- functions (accept_invitation, platform company creation and status changes) run as the table owner and are
-- not affected, nor are migrations.
--
-- Error codes raised (mapped by apps/api/src/tenancy/pg-store.ts):
--   OTRG1  the caller's role may not make this change
--   OTRG2  the change would leave the company without an active company admin

-- ── Helpers (SECURITY DEFINER: answer only for the caller, in the current company) ─────────────────────────

create or replace function app.current_user_company_role() returns text
  language sql stable security definer
  set search_path = ''
as $$
  select m.role from public.company_memberships m
   where m.company_id = app.current_company_id()
     and m.user_id = app.current_user_id()
     and m.status = 'active'
$$;
revoke all on function app.current_user_company_role() from public;

-- Mirrors canInviteRole(): company admins may invite any role; HR managers only line managers and employees,
-- and only when the company allows it; nobody else may invite.
create or replace function app.current_user_can_invite_role(p_role text) returns boolean
  language sql stable security definer
  set search_path = ''
as $$
  select case app.current_user_company_role()
           when 'company_admin' then true
           when 'hr_manager' then p_role in ('line_manager', 'employee')
             and coalesce((select c.hr_managers_can_invite from public.companies c
                            where c.id = app.current_company_id()), false)
           else false
         end
$$;
revoke all on function app.current_user_can_invite_role(text) from public;

-- Does the current company have an active company admin other than membership p_except?
create or replace function app.company_has_other_active_admin(p_except uuid) returns boolean
  language sql stable security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.company_memberships m
     where m.company_id = app.current_company_id()
       and m.id <> p_except
       and m.role = 'company_admin'
       and m.status = 'active'
  )
$$;
revoke all on function app.company_has_other_active_admin(uuid) from public;

-- ── company_memberships: only company admins change roles or status; never the last admin away ────────────
-- SECURITY INVOKER on purpose: current_user is then the role running the statement, so the guard applies to
-- app_api and stands aside for the owner-run SECURITY DEFINER functions.

create or replace function app.company_memberships_role_guard() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if current_user <> 'app_api' then
    return new;
  end if;
  if app.current_user_company_role() is distinct from 'company_admin' then
    raise exception 'only company admins change members' using errcode = 'OTRG1';
  end if;
  if old.role = 'company_admin' and old.status = 'active'
     and not (new.role = 'company_admin' and new.status = 'active')
     and not app.company_has_other_active_admin(old.id) then
    raise exception 'a company needs an active company admin' using errcode = 'OTRG2';
  end if;
  return new;
end
$$;
revoke all on function app.company_memberships_role_guard() from public;

drop trigger if exists company_memberships_role_guard on public.company_memberships;
create trigger company_memberships_role_guard
  before update on public.company_memberships
  for each row execute function app.company_memberships_role_guard();

-- ── company_invitations: only roles the caller may invite, both before and after the change ───────────────

create or replace function app.company_invitations_role_guard() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if current_user <> 'app_api' then
    return new;
  end if;
  if not app.current_user_can_invite_role(new.role)
     or (tg_op = 'UPDATE' and not app.current_user_can_invite_role(old.role)) then
    raise exception 'not allowed to invite or manage this role' using errcode = 'OTRG1';
  end if;
  return new;
end
$$;
revoke all on function app.company_invitations_role_guard() from public;

drop trigger if exists company_invitations_role_guard on public.company_invitations;
create trigger company_invitations_role_guard
  before insert or update on public.company_invitations
  for each row execute function app.company_invitations_role_guard();

-- ── companies: only company admins edit company settings ─────────────────────────────────────────────────

create or replace function app.companies_role_guard() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if current_user <> 'app_api' then
    return new;
  end if;
  if app.current_user_company_role() is distinct from 'company_admin' then
    raise exception 'only company admins change company settings' using errcode = 'OTRG1';
  end if;
  return new;
end
$$;
revoke all on function app.companies_role_guard() from public;

drop trigger if exists companies_role_guard on public.companies;
create trigger companies_role_guard
  before update on public.companies
  for each row execute function app.companies_role_guard();
