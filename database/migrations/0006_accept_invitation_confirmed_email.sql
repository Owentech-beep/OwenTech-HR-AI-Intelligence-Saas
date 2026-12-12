-- 0006 Invitation acceptance uses the CONFIRMED email from Supabase Auth (security review M1, L2).
--
-- Before: app.accept_invitation compared the invitation email with p_email, which the API took from the
-- JWT. The JWT email is only as trustworthy as the project's Auth settings (e.g. "Confirm email").
-- Now: the email is read from auth.users for the caller and must have email_confirmed_at set. p_email is
-- kept in the signature (no API/grant change) but is no longer trusted for the check.
-- Also: invitations into a suspended or cancelled company are "not available" (OTNF1).
--
-- Safe to re-run: create or replace only. No data is changed.

create or replace function app.accept_invitation(
  p_invitation_id uuid,
  p_email         text,
  p_full_name     text,
  p_request_id    text
)
  returns table (company_id uuid, membership_id uuid, outcome text)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid        uuid := app.require_user_id();
  inv        public.company_invitations%rowtype;
  mem        public.company_memberships%rowtype;
  v_out      text;
  v_email    text;
  v_cstatus  text;
begin
  select * into inv from public.company_invitations i where i.id = p_invitation_id for update;

  if not found then
    raise exception 'invitation not available' using errcode = 'OTNF1';
  end if;

  -- Idempotent replay by the same user.
  if inv.status = 'accepted' and inv.accepted_by = uid then
    select * into mem from public.company_memberships m
      where m.company_id = inv.company_id and m.user_id = uid;
    return query select inv.company_id, mem.id, 'already_accepted'::text;
    return;
  end if;

  if inv.status <> 'pending' or inv.expires_at <= now() then
    raise exception 'invitation not available' using errcode = 'OTNF1';
  end if;

  select c.status into v_cstatus from public.companies c where c.id = inv.company_id;
  if v_cstatus is null or v_cstatus not in ('trial', 'active') then
    raise exception 'invitation not available' using errcode = 'OTNF1';
  end if;

  -- The caller's email as Supabase Auth knows it, and only once confirmed. Never the client's word for it.
  select lower(u.email) into v_email
    from auth.users u
    where u.id = uid and u.email_confirmed_at is not null and u.deleted_at is null;

  if v_email is null or v_email <> inv.email then
    raise exception 'invitation email mismatch' using errcode = 'OTEM1';
  end if;

  insert into public.user_profiles (id, email, full_name)
    values (uid, v_email, nullif(left(p_full_name, 200), ''))
  on conflict (id) do update set email = excluded.email;

  select * into mem from public.company_memberships m
    where m.company_id = inv.company_id and m.user_id = uid
    for update;

  if not found then
    insert into public.company_memberships (company_id, user_id, role, status, invited_by)
      values (inv.company_id, uid, inv.role, 'active', inv.invited_by)
      returning * into mem;
    v_out := 'created';
  elsif mem.status = 'deactivated' then
    update public.company_memberships m
      set status = 'active', role = inv.role, invited_by = inv.invited_by
      where m.id = mem.id
      returning * into mem;
    v_out := 'reactivated';
  else
    -- Already an active member: never change their role through an invitation.
    v_out := 'already_member';
  end if;

  update public.company_invitations i
    set status = 'accepted', accepted_by = uid, accepted_at = now()
    where i.id = inv.id;

  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (inv.company_id, uid, 'invitation.accepted', 'membership', mem.id,
            jsonb_build_object('invitationId', inv.id, 'role', mem.role, 'outcome', v_out),
            left(p_request_id, 64));

  return query select inv.company_id, mem.id, v_out;
end
$$;

-- create or replace keeps existing grants; restated so this file is correct on its own.
revoke all on function app.accept_invitation(uuid, text, text, text) from public;
grant execute on function app.accept_invitation(uuid, text, text, text) to app_api;
