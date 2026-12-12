-- 0008 Invitation preview for the accept page (M2 invitation acceptance workflow, docs/api.md).
--
-- Lets the INVITED person (and only them) see what an invitation is for and its exact state before
-- accepting: company name, role, expiry, and whether it is pending, expired, revoked, already used or
-- currently unavailable (company suspended/cancelled). Read-only: changes nothing and writes no audit row.
--
-- Who may look: the caller's CONFIRMED email in auth.users must equal the invitation email (same rule as
-- app.accept_invitation since 0006). Anyone else gets OTEM1 (403); an unknown id gets OTNF1 (404). Nothing
-- about another company is ever returned to a non-invitee.
--
-- Safe to re-run: create or replace only.

create or replace function app.invitation_preview(p_invitation_id uuid)
  returns table (
    invitation_id   uuid,
    company_name    text,
    role            text,
    status          text,
    expires_at      timestamptz,
    accepted_by_me  boolean,
    already_member  boolean
  )
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid       uuid := app.require_user_id();
  inv       public.company_invitations%rowtype;
  v_email   text;
  v_company public.companies%rowtype;
  v_status  text;
begin
  select * into inv from public.company_invitations i where i.id = p_invitation_id;
  if not found then
    raise exception 'invitation not available' using errcode = 'OTNF1';
  end if;

  select lower(u.email) into v_email
    from auth.users u
    where u.id = uid and u.email_confirmed_at is not null and u.deleted_at is null;
  if v_email is null or v_email <> inv.email then
    raise exception 'invitation email mismatch' using errcode = 'OTEM1';
  end if;

  select * into v_company from public.companies c where c.id = inv.company_id;

  v_status := case
    when inv.status = 'accepted' then 'accepted'
    when inv.status = 'revoked' then 'revoked'
    when inv.status = 'expired' or inv.expires_at <= now() then 'expired'
    when v_company.status not in ('trial', 'active') then 'unavailable'
    else 'pending'
  end;

  return query select
    inv.id,
    v_company.name,
    inv.role,
    v_status,
    inv.expires_at,
    coalesce(inv.accepted_by = uid, false),
    exists (
      select 1 from public.company_memberships m
      where m.company_id = inv.company_id and m.user_id = uid and m.status = 'active'
    );
end
$$;

revoke all on function app.invitation_preview(uuid) from public;
grant execute on function app.invitation_preview(uuid) to app_api;
