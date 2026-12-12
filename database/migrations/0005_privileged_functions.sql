-- 0005 Narrow SECURITY DEFINER functions (M2 plan §5/§6, ADR-004).
--
-- Why: RLS on tenant tables is keyed ONLY on app.current_company_id(). A few M2 operations legitimately
-- need to cross that boundary in a tightly controlled way:
--   * resolve the caller's own memberships before a company is selected (GET /me, tenant middleware);
--   * accept an invitation into a company the caller is not yet a member of;
--   * platform-owner create / list / suspend / reactivate companies (aggregate data only).
-- Each function: runs with search_path = '', derives the caller from app.current_user_id() (set by the
-- API from the verified JWT, never from the request), checks authorisation itself, returns only the
-- minimum columns, and writes its own audit event. EXECUTE is granted to app_api only.
-- No function returns another tenant's member list, documents or content.
--
-- Error codes raised (mapped by the API):
--   OTNF1  not found / not available (also used for expired invitations, so nothing leaks)
--   OTEM1  invitation email does not match the signed-in user
--   OTPA1  caller is not a platform admin
--   OTST1  invalid company status transition
--   OTUN1  no user context set

-- ── Caller helpers ───────────────────────────────────────────────────────────

create or replace function app.require_user_id() returns uuid
  language plpgsql stable
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.current_user_id();
begin
  if uid is null then
    raise exception 'no user context' using errcode = 'OTUN1';
  end if;
  return uid;
end
$$;

create or replace function app.is_platform_admin() returns boolean
  language sql stable security definer
  set search_path = ''
as $$
  select exists (select 1 from public.platform_admins pa where pa.user_id = app.current_user_id())
$$;

create or replace function app.require_platform_admin() returns uuid
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_user_id();
begin
  if not exists (select 1 from public.platform_admins pa where pa.user_id = uid) then
    raise exception 'not a platform admin' using errcode = 'OTPA1';
  end if;
  return uid;
end
$$;

-- ── Membership resolution (caller's own rows only) ───────────────────────────

create or replace function app.my_memberships()
  returns table (
    membership_id    uuid,
    role             text,
    company_id       uuid,
    company_name     text,
    company_slug     text,
    company_status   text,
    company_timezone text
  )
  language sql stable security definer
  set search_path = ''
as $$
  select m.id, m.role, c.id, c.name, c.slug, c.status, c.timezone
  from public.company_memberships m
  join public.companies c on c.id = m.company_id
  where m.user_id = app.current_user_id()
    and m.status = 'active'
  order by c.name, c.id
$$;

-- ── Invitation acceptance ────────────────────────────────────────────────────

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
  uid   uuid := app.require_user_id();
  inv   public.company_invitations%rowtype;
  mem   public.company_memberships%rowtype;
  v_out text;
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

  if inv.email <> lower(p_email) then
    raise exception 'invitation email mismatch' using errcode = 'OTEM1';
  end if;

  insert into public.user_profiles (id, email, full_name)
    values (uid, lower(p_email), nullif(left(p_full_name, 200), ''))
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

-- ── Platform owner (aggregate only) ──────────────────────────────────────────

create or replace function app.platform_list_companies(p_request_id text)
  returns table (
    id           uuid,
    name         text,
    slug         text,
    status       text,
    timezone     text,
    member_count integer,
    created_at   timestamptz
  )
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_platform_admin();
begin
  insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json, request_id)
    values (null, uid, 'platform.companies_listed', 'company', '{}'::jsonb, left(p_request_id, 64));

  return query
    select c.id, c.name, c.slug, c.status, c.timezone,
           (select count(*)::integer from public.company_memberships m
              where m.company_id = c.id and m.status = 'active'),
           c.created_at
    from public.companies c
    order by c.created_at desc, c.id;
end
$$;

create or replace function app.platform_create_company(
  p_name              text,
  p_slug              text,
  p_timezone          text,
  p_first_admin_email text,
  p_invite_ttl        interval,
  p_request_id        text
)
  returns table (company_id uuid, invitation_id uuid, created_at timestamptz)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid   uuid := app.require_platform_admin();
  c_id  uuid;
  c_at  timestamptz;
  i_id  uuid;
begin
  insert into public.companies (name, slug, timezone, status)
    values (p_name, p_slug, p_timezone, 'trial')
    returning public.companies.id, public.companies.created_at into c_id, c_at;

  insert into public.company_invitations (company_id, email, role, status, invited_by, expires_at)
    values (c_id, lower(p_first_admin_email), 'company_admin', 'pending',
            (select up.id from public.user_profiles up where up.id = uid), now() + p_invite_ttl)
    returning public.company_invitations.id into i_id;

  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (c_id, uid, 'company.created', 'company', c_id, jsonb_build_object('slug', p_slug), left(p_request_id, 64)),
           (c_id, uid, 'invitation.created', 'invitation', i_id,
            jsonb_build_object('role', 'company_admin', 'byPlatformAdmin', true), left(p_request_id, 64));

  return query select c_id, i_id, c_at;
end
$$;

create or replace function app.platform_set_company_status(
  p_company_id uuid,
  p_status     text,
  p_reason     text,
  p_request_id text
)
  returns table (id uuid, name text, slug text, status text, timezone text, member_count integer, created_at timestamptz)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid  uuid := app.require_platform_admin();
  cur  text;
begin
  select c.status into cur from public.companies c where c.id = p_company_id for update;
  if not found then
    raise exception 'company not found' using errcode = 'OTNF1';
  end if;

  if p_status = 'suspended' and cur not in ('trial', 'active') then
    raise exception 'invalid transition' using errcode = 'OTST1';
  elsif p_status = 'active' and cur <> 'suspended' then
    raise exception 'invalid transition' using errcode = 'OTST1';
  elsif p_status not in ('suspended', 'active') then
    raise exception 'invalid transition' using errcode = 'OTST1';
  end if;

  update public.companies c set status = p_status where c.id = p_company_id;

  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (p_company_id, uid,
            case when p_status = 'suspended' then 'company.suspended' else 'company.reactivated' end,
            'company', p_company_id,
            jsonb_build_object('fromStatus', cur, 'reason', left(coalesce(p_reason, ''), 200)),
            left(p_request_id, 64));

  return query
    select c.id, c.name, c.slug, c.status, c.timezone,
           (select count(*)::integer from public.company_memberships m
              where m.company_id = c.id and m.status = 'active'),
           c.created_at
    from public.companies c where c.id = p_company_id;
end
$$;

-- ── Execute grants: app_api only ─────────────────────────────────────────────

revoke all on function app.require_user_id() from public;
revoke all on function app.is_platform_admin() from public;
revoke all on function app.require_platform_admin() from public;
revoke all on function app.my_memberships() from public;
revoke all on function app.accept_invitation(uuid, text, text, text) from public;
revoke all on function app.platform_list_companies(text) from public;
revoke all on function app.platform_create_company(text, text, text, text, interval, text) from public;
revoke all on function app.platform_set_company_status(uuid, text, text, text) from public;

grant execute on function app.require_user_id() to app_api;
grant execute on function app.is_platform_admin() to app_api;
grant execute on function app.my_memberships() to app_api;
grant execute on function app.accept_invitation(uuid, text, text, text) to app_api;
grant execute on function app.platform_list_companies(text) to app_api;
grant execute on function app.platform_create_company(text, text, text, text, interval, text) to app_api;
grant execute on function app.platform_set_company_status(uuid, text, text, text) to app_api;
