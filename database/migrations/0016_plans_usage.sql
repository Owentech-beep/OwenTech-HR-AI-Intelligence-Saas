-- 0016 Plans, entitlements and usage (M7 plan §6, Technical Spec §9, PRD §5.5/§5.6/§5.8, ADR-009).
--
-- * ai_unit_rates is a global, versioned "rand per standard unit" rate. A BEFORE INSERT trigger on usage_events
--   stamps every new event with the rate in force and its units (cost in ZAR ÷ rate, rounded to 4 places), so
--   the API and the worker can never disagree and no client can choose its own units.
-- * Document embeddings (worker) are costed for OwenTech but do not count toward a customer's allowance.
-- * Every company has exactly one current subscription (trial / active / past_due). New companies get an
--   Essential trial from a trigger, whatever path creates them (platform API, dev bootstrap).
-- * Limits: the plan version's seat cap and unit allowance, unless a platform admin set a per-company override
--   (companies.employee_limit / monthly_ai_credit_limit). No subscription → nothing allowed (fail closed).
-- * The usage month is the calendar month in South African time (Owen, 2026-12-14).
-- * Seats = active members + pending, unexpired invitations. Triggers on invitations and memberships enforce
--   the cap under a per-company advisory lock, so concurrent invites cannot both slip in.
-- * usage_blocks: paid extra units for one month, granted only by a platform admin. usage_alerts: the 80% and
--   100% warnings, at most once per company, month and threshold.
-- Grants and RLS: database/policies/0006_m7_usage_grants_and_rls.sql.
--
-- Error codes raised (mapped by the API):
--   OTSL1  seat limit reached
--   OTPL1  plan not available (unknown, retired, or has no usage block price)
--   OTUR1  no AI unit rate in force (configuration error)
--   OTNF1, OTPA1, OTST1, OTUN1 as in 0005.
--
-- Safe to re-run: create-if-missing, create or replace, and guarded backfills. Nothing is dropped except the
-- usage_events event_type CHECK, which is recreated wider in the same transaction.

-- ── ai_unit_rates (global, not tenant data) ──────────────────────────────────

create table if not exists public.ai_unit_rates (
  id              uuid primary key default gen_random_uuid(),
  zar_per_unit    numeric(12, 6) not null check (zar_per_unit > 0),
  basis_note      text not null check (char_length(basis_note) between 1 and 300),
  effective_from  timestamptz not null,
  effective_to    timestamptz,
  created_at      timestamptz not null default now(),
  constraint ai_unit_rates_effective_from_key unique (effective_from),
  constraint ai_unit_rates_dates check (effective_to is null or effective_to > effective_from)
);

-- 5,000 input + 1,000 output tokens, 70% Haiku 5.5 / 30% Sonnet 5.5 at list price = US$0.0067;
-- × R17.4699/US$ (cost model B2, 11 Dec 2026) = R0.117048.
insert into public.ai_unit_rates (zar_per_unit, basis_note, effective_from)
select 0.117048,
       'Cost model B2: 5,000 in + 1,000 out tokens, 70% Haiku 5.5 / 30% Sonnet 5.5, USD/ZAR 17.4699',
       timestamptz '2026-12-01 00:00:00+00'
where not exists (
  select 1 from public.ai_unit_rates r where r.effective_from = timestamptz '2026-12-01 00:00:00+00'
);

-- ── usage_events: unit rate, units, allowance flag, document embeddings ──────

alter table public.usage_events
  add column if not exists ai_unit_rate_id uuid references public.ai_unit_rates (id);
alter table public.usage_events
  add column if not exists counts_toward_allowance boolean not null default true;

alter table public.usage_events drop constraint if exists usage_events_event_type_check;
alter table public.usage_events add constraint usage_events_event_type_check
  check (event_type in ('chat_completion', 'query_embedding', 'document_embedding'));

-- Backfill events recorded before M7 (dev data only).
update public.usage_events e
   set ai_unit_rate_id = r.id,
       standard_units_consumed = round(e.estimated_cost_zar / r.zar_per_unit, 4)
  from public.ai_unit_rates r
 where e.ai_unit_rate_id is null
   and r.effective_from <= e.created_at
   and (r.effective_to is null or r.effective_to > e.created_at);

create or replace function app.usage_events_before_insert() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
declare
  r_id   uuid;
  r_zar  numeric;
begin
  select r.id, r.zar_per_unit into r_id, r_zar
    from public.ai_unit_rates r
   where r.effective_from <= new.created_at
     and (r.effective_to is null or r.effective_to > new.created_at)
   order by r.effective_from desc
   limit 1;
  if r_id is null then
    raise exception 'no AI unit rate in force' using errcode = 'OTUR1';
  end if;
  new.ai_unit_rate_id := r_id;
  new.standard_units_consumed := round(new.estimated_cost_zar / r_zar, 4);
  new.counts_toward_allowance := new.event_type <> 'document_embedding';
  return new;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'usage_events_before_insert' and tgrelid = 'public.usage_events'::regclass
  ) then
    create trigger usage_events_before_insert before insert on public.usage_events
      for each row execute function app.usage_events_before_insert();
  end if;
end
$$;

-- ── plan_catalog: usage blocks and feature switches ──────────────────────────

alter table public.plan_catalog
  add column if not exists usage_block_units integer check (usage_block_units is null or usage_block_units > 0);
alter table public.plan_catalog
  add column if not exists usage_block_price_zar numeric(12, 2)
    check (usage_block_price_zar is null or usage_block_price_zar >= 0);

-- Every MVP feature on every plan for the pilot (Owen, 2026-12-14). PRD §10: R599 per 1,000 extra units.
update public.plan_catalog
   set features_json = '{"assistant": true, "knowledge": true, "hr_requests": true,
                         "email_notifications": true, "usage_dashboard": true}'::jsonb,
       usage_block_units = coalesce(usage_block_units, 1000),
       usage_block_price_zar = coalesce(usage_block_price_zar, 599.00)
 where code in ('essential', 'professional', 'business')
   and version = 1
   and features_json = '{}'::jsonb;

-- ── tenant_subscriptions: one current subscription per company ───────────────

create unique index if not exists tenant_subscriptions_one_current_idx
  on public.tenant_subscriptions (company_id)
  where status in ('trial', 'active', 'past_due');

-- The plan new companies start on: the newest available Essential version.
create or replace function app.default_plan_id() returns uuid
  language sql stable security definer
  set search_path = ''
as $$
  select p.id
    from public.plan_catalog p
   where p.code = 'essential'
     and p.status in ('draft', 'active')
     and (p.active_from is null or p.active_from <= now())
     and (p.active_to is null or p.active_to > now())
   order by p.version desc
   limit 1
$$;

create or replace function app.companies_before_insert_plan() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
declare
  v_code text;
  v_ver  integer;
begin
  select p.code, p.version into v_code, v_ver from public.plan_catalog p where p.id = app.default_plan_id();
  if v_code is null then
    raise exception 'no default plan' using errcode = 'OTPL1';
  end if;
  new.plan_code := v_code;
  new.plan_version := v_ver;
  return new;
end
$$;

create or replace function app.companies_after_insert_subscription() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
begin
  insert into public.tenant_subscriptions (company_id, plan_catalog_id, status)
    values (new.id, app.default_plan_id(), 'trial');
  return null;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'companies_before_insert_plan' and tgrelid = 'public.companies'::regclass
  ) then
    create trigger companies_before_insert_plan before insert on public.companies
      for each row execute function app.companies_before_insert_plan();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'companies_after_insert_subscription' and tgrelid = 'public.companies'::regclass
  ) then
    create trigger companies_after_insert_subscription after insert on public.companies
      for each row execute function app.companies_after_insert_subscription();
  end if;
end
$$;

-- Backfill: existing companies without a current subscription get an Essential trial.
insert into public.tenant_subscriptions (company_id, plan_catalog_id, status)
select c.id, app.default_plan_id(), 'trial'
  from public.companies c
 where app.default_plan_id() is not null
   and not exists (
     select 1 from public.tenant_subscriptions s
      where s.company_id = c.id and s.status in ('trial', 'active', 'past_due')
   );

update public.companies c
   set plan_code = p.code, plan_version = p.version
  from public.tenant_subscriptions s
  join public.plan_catalog p on p.id = s.plan_catalog_id
 where s.company_id = c.id
   and s.status in ('trial', 'active', 'past_due')
   and (c.plan_code is distinct from p.code or c.plan_version is distinct from p.version);

-- ── usage_blocks and usage_alerts ────────────────────────────────────────────

create table if not exists public.usage_blocks (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies (id),
  period_start  timestamptz not null,
  units         integer not null check (units > 0),
  price_zar     numeric(12, 2) not null check (price_zar >= 0),
  status        text not null default 'active' check (status in ('active', 'void')),
  granted_by    uuid references public.user_profiles (id) on delete set null,
  note          text check (note is null or char_length(note) <= 200),
  voided_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint usage_blocks_company_id_id_key unique (company_id, id)
);
create index if not exists usage_blocks_company_period_idx on public.usage_blocks (company_id, period_start);

create table if not exists public.usage_alerts (
  company_id    uuid not null references public.companies (id),
  period_start  timestamptz not null,
  threshold     smallint not null check (threshold in (80, 100)),
  created_at    timestamptz not null default now(),
  primary key (company_id, period_start, threshold)
);

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'usage_blocks_touch_updated_at' and tgrelid = 'public.usage_blocks'::regclass
  ) then
    create trigger usage_blocks_touch_updated_at before update on public.usage_blocks
      for each row execute function app.touch_updated_at();
  end if;
end
$$;

-- ── Internal helpers (not granted to app_api) ────────────────────────────────

-- Start of the usage month that contains p_at: 00:00 on the 1st, South African time.
create or replace function app.usage_period_start(p_at timestamptz) returns timestamptz
  language sql stable
  set search_path = ''
as $$
  select date_trunc('month', p_at at time zone 'Africa/Johannesburg') at time zone 'Africa/Johannesburg'
$$;

create or replace function app.usage_period_end(p_at timestamptz) returns timestamptz
  language sql stable
  set search_path = ''
as $$
  select (date_trunc('month', p_at at time zone 'Africa/Johannesburg') + interval '1 month')
           at time zone 'Africa/Johannesburg'
$$;

-- The company's effective limits. seat_cap null = unlimited (only when the plan says so); no current
-- subscription → 0 seats and 0 units.
create or replace function app.company_limits(p_company_id uuid)
  returns table (
    subscription_status  text,
    plan_id              uuid,
    plan_code            text,
    plan_name            text,
    plan_version         integer,
    plan_status          text,
    monthly_fee_zar      numeric,
    seat_cap             integer,
    unit_allowance       integer,
    features             jsonb,
    block_size           integer,
    block_price_zar      numeric
  )
  language sql stable security definer
  set search_path = ''
as $$
  select s.status, p.id, p.code, p.name, p.version, p.status, p.monthly_fee_zar,
         case when p.id is null then coalesce(c.employee_limit, 0)
              else coalesce(c.employee_limit, p.employee_seat_cap) end,
         case when p.id is null then coalesce(c.monthly_ai_credit_limit, 0)
              else coalesce(c.monthly_ai_credit_limit, p.monthly_ai_unit_allowance) end,
         coalesce(p.features_json, '{}'::jsonb),
         p.usage_block_units, p.usage_block_price_zar
    from public.companies c
    left join public.tenant_subscriptions s
      on s.company_id = c.id and s.status in ('trial', 'active', 'past_due')
    left join public.plan_catalog p on p.id = s.plan_catalog_id
   where c.id = p_company_id
$$;

create or replace function app.company_seat_counts(p_company_id uuid)
  returns table (members integer, pending_invites integer)
  language sql stable security definer
  set search_path = ''
as $$
  select (select count(*)::integer from public.company_memberships m
           where m.company_id = p_company_id and m.status = 'active'),
         (select count(*)::integer from public.company_invitations i
           where i.company_id = p_company_id and i.status = 'pending' and i.expires_at > now())
$$;

create or replace function app.company_units_used(p_company_id uuid, p_from timestamptz, p_to timestamptz)
  returns numeric
  language sql stable security definer
  set search_path = ''
as $$
  select coalesce(sum(e.standard_units_consumed), 0)
    from public.usage_events e
   where e.company_id = p_company_id
     and e.counts_toward_allowance
     and e.created_at >= p_from and e.created_at < p_to
$$;

create or replace function app.company_block_units(p_company_id uuid, p_period_start timestamptz)
  returns integer
  language sql stable security definer
  set search_path = ''
as $$
  select coalesce(sum(b.units), 0)::integer
    from public.usage_blocks b
   where b.company_id = p_company_id and b.period_start = p_period_start and b.status = 'active'
$$;

-- Raises OTNF1 unless the caller is an active member of the current company (optionally with one of p_roles).
create or replace function app.require_current_member(p_roles text[] default null) returns uuid
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_user_id();
  cid uuid := app.current_company_id();
begin
  if cid is null or not exists (
    select 1 from public.company_memberships m
     where m.company_id = cid and m.user_id = uid and m.status = 'active'
       and (p_roles is null or m.role = any (p_roles))
  ) then
    raise exception 'not available' using errcode = 'OTNF1';
  end if;
  return cid;
end
$$;

-- ── Seat cap guards ──────────────────────────────────────────────────────────

-- Raises OTSL1 if adding p_adding seats (members or pending invitations, excluding the row p_exclude_*)
-- would exceed the cap. Serialised per company.
create or replace function app.check_seat_cap(
  p_company_id          uuid,
  p_exclude_member_id   uuid,
  p_exclude_invite_id   uuid,
  p_count_invites       boolean
) returns void
  language plpgsql volatile security definer
  set search_path = ''
as $$
declare
  v_cap      integer;
  v_members  integer;
  v_pending  integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('owentech.seats:' || p_company_id::text, 0));
  select l.seat_cap into v_cap from app.company_limits(p_company_id) l;
  if not found then
    raise exception 'company not found' using errcode = 'OTNF1';
  end if;
  if v_cap is null then
    return; -- unlimited (contracted plan)
  end if;
  select count(*)::integer into v_members from public.company_memberships m
   where m.company_id = p_company_id and m.status = 'active'
     and (p_exclude_member_id is null or m.id <> p_exclude_member_id);
  if p_count_invites then
    select count(*)::integer into v_pending from public.company_invitations i
     where i.company_id = p_company_id and i.status = 'pending' and i.expires_at > now()
       and (p_exclude_invite_id is null or i.id <> p_exclude_invite_id);
  end if;
  if v_members + v_pending + 1 > v_cap then
    raise exception 'seat limit reached' using errcode = 'OTSL1';
  end if;
end
$$;

create or replace function app.company_invitations_seat_guard() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
begin
  if new.status = 'pending' and new.expires_at > now() then
    if tg_op = 'INSERT' then
      perform app.check_seat_cap(new.company_id, null, new.id, true);
    elsif not (old.status = 'pending' and old.expires_at > now()) then
      perform app.check_seat_cap(new.company_id, null, new.id, true);
    end if;
  end if;
  return new;
end
$$;

-- A member joining (or being reactivated) needs a free seat among ACTIVE members. Their own pending invitation
-- was already counted when it was sent, so invitations are not counted here.
create or replace function app.company_memberships_seat_guard() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
begin
  if new.status = 'active' then
    if tg_op = 'INSERT' then
      perform app.check_seat_cap(new.company_id, new.id, null, false);
    elsif old.status <> 'active' then
      perform app.check_seat_cap(new.company_id, new.id, null, false);
    end if;
  end if;
  return new;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'company_invitations_seat_guard' and tgrelid = 'public.company_invitations'::regclass
  ) then
    create trigger company_invitations_seat_guard before insert or update on public.company_invitations
      for each row execute function app.company_invitations_seat_guard();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'company_memberships_seat_guard' and tgrelid = 'public.company_memberships'::regclass
  ) then
    create trigger company_memberships_seat_guard before insert or update on public.company_memberships
      for each row execute function app.company_memberships_seat_guard();
  end if;
end
$$;

-- ── Tenant functions (granted to app_api) ────────────────────────────────────

-- The current company's plan, limits and this month's usage. Any active member may call it; the API decides
-- which fields each role sees.
create or replace function app.company_usage_state()
  returns table (
    subscription_status  text,
    plan_code            text,
    plan_name            text,
    plan_version         integer,
    plan_status          text,
    features             jsonb,
    seat_cap             integer,
    seats_used           integer,
    pending_invites      integer,
    unit_allowance       integer,
    block_units          integer,
    units_used           numeric,
    period_start         timestamptz,
    period_end           timestamptz,
    alerted_80           boolean,
    alerted_100          boolean,
    block_size           integer,
    block_price_zar      numeric
  )
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  cid     uuid := app.require_current_member(null);
  v_from  timestamptz := app.usage_period_start(now());
  v_to    timestamptz := app.usage_period_end(now());
begin
  return query
    select l.subscription_status, l.plan_code, l.plan_name, l.plan_version, l.plan_status, l.features,
           l.seat_cap, sc.members, sc.pending_invites, l.unit_allowance,
           app.company_block_units(cid, v_from),
           app.company_units_used(cid, v_from, v_to),
           v_from, v_to,
           exists (select 1 from public.usage_alerts a
                    where a.company_id = cid and a.period_start = v_from and a.threshold = 80),
           exists (select 1 from public.usage_alerts a
                    where a.company_id = cid and a.period_start = v_from and a.threshold = 100),
           l.block_size, l.block_price_zar
      from app.company_limits(cid) l
     cross join app.company_seat_counts(cid) sc;
end
$$;

-- Called by the API in the same transaction that records usage. Records the 80%/100% warnings the company has
-- just reached (once per month each) and queues one notify.email job to its company admins for each. Returns
-- the thresholds newly reached.
create or replace function app.usage_record_crossings(p_request_id text)
  returns table (threshold smallint)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  cid      uuid := app.require_current_member(null);
  v_from   timestamptz := app.usage_period_start(now());
  v_to     timestamptz := app.usage_period_end(now());
  v_total  numeric;
  v_used   numeric;
  v_t      smallint;
  v_new    integer;
  v_admins uuid[];
  v_period text := to_char(app.usage_period_start(now()) at time zone 'Africa/Johannesburg', 'YYYY-MM');
begin
  select l.unit_allowance + app.company_block_units(cid, v_from) into v_total from app.company_limits(cid) l;
  v_used := app.company_units_used(cid, v_from, v_to);
  if coalesce(v_total, 0) <= 0 then
    return;
  end if;

  foreach v_t in array array[80, 100]::smallint[]
  loop
    if v_used * 100 >= v_total * v_t then
      insert into public.usage_alerts (company_id, period_start, threshold)
        values (cid, v_from, v_t)
      on conflict do nothing;
      get diagnostics v_new = row_count;
      if v_new > 0 then
        select coalesce(array_agg(m.user_id order by m.created_at), '{}') into v_admins
          from (select m.user_id, m.created_at from public.company_memberships m
                 where m.company_id = cid and m.status = 'active' and m.role = 'company_admin'
                 order by m.created_at limit 50) m;
        if cardinality(v_admins) > 0 then
          insert into public.jobs (company_id, type, idempotency_key, payload_json, correlation_id)
            values (cid, 'notify.email', 'usage-threshold:' || v_period || ':' || v_t,
                    jsonb_build_object('template', 'usage_threshold', 'threshold', v_t, 'period', v_period,
                                       'recipients', to_jsonb(v_admins)),
                    left(p_request_id, 64))
          on conflict (company_id, idempotency_key) do nothing;
        end if;
        insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json, request_id)
          values (cid, null, 'usage.threshold_reached', 'company',
                  jsonb_build_object('threshold', v_t, 'period', v_period), left(p_request_id, 64));
        threshold := v_t;
        return next;
      end if;
    end if;
  end loop;
end
$$;

-- Company dashboard (PRD §5.5) for company admins and HR managers: totals and safe labels only — no question,
-- answer, request or comment text and no names.
create or replace function app.company_dashboard() returns jsonb
  language plpgsql stable security definer
  set search_path = ''
as $$
declare
  cid     uuid := app.require_current_member(array['company_admin', 'hr_manager']);
  v_from  timestamptz := app.usage_period_start(now());
  v_to    timestamptz := app.usage_period_end(now());
begin
  return jsonb_build_object(
    'activeUsers', (
      select count(distinct x.uid)::integer from (
        select m.user_id as uid from public.messages m
         where m.company_id = cid and m.role = 'user' and m.created_at >= v_from and m.created_at < v_to
        union
        select r.requester_user_id from public.hr_requests r
         where r.company_id = cid and r.created_at >= v_from and r.created_at < v_to
      ) x where x.uid is not null),
    'documentsByStatus', (
      select coalesce(jsonb_object_agg(d.status, d.n), '{}'::jsonb) from (
        select k.status, count(*)::integer as n from public.knowledge_documents k
         where k.company_id = cid and k.status <> 'archived' group by k.status) d),
    'requestsByStatus', (
      select coalesce(jsonb_object_agg(q.status, q.n), '{}'::jsonb) from (
        select r.status, count(*)::integer as n from public.hr_requests r
         where r.company_id = cid group by r.status) q),
    'requestsCreated', (
      select count(*)::integer from public.hr_requests r
       where r.company_id = cid and r.created_at >= v_from and r.created_at < v_to),
    'medianFirstResponseHours', (
      select round((percentile_cont(0.5) within group (
               order by extract(epoch from (r.first_response_at - r.created_at))))::numeric / 3600, 1)
        from public.hr_requests r
       where r.company_id = cid and r.first_response_at is not null
         and r.created_at >= now() - interval '90 days'),
    'answers', (
      select jsonb_build_object(
               'answered', count(*) filter (where m.outcome = 'answered'),
               'abstained', count(*) filter (where m.outcome = 'abstained'))
        from public.messages m
       where m.company_id = cid and m.role = 'assistant' and m.created_at >= v_from and m.created_at < v_to),
    'abstentionReasons', (
      select coalesce(jsonb_agg(jsonb_build_object('reason', a.reason, 'count', a.n) order by a.n desc, a.reason),
                      '[]'::jsonb)
        from (select m.abstain_reason as reason, count(*)::integer as n from public.messages m
               where m.company_id = cid and m.role = 'assistant' and m.outcome = 'abstained'
                 and m.abstain_reason is not null and m.created_at >= v_from and m.created_at < v_to
               group by m.abstain_reason) a),
    'feedback', (
      select jsonb_build_object(
               'helpful', count(*) filter (where f.rating = 'helpful'),
               'notHelpful', count(*) filter (where f.rating = 'not_helpful'))
        from public.message_feedback f
       where f.company_id = cid and f.updated_at >= v_from and f.updated_at < v_to),
    'unitsByDay', (
      select coalesce(jsonb_agg(jsonb_build_object('day', u.day, 'units', u.units) order by u.day), '[]'::jsonb)
        from (select to_char(e.created_at at time zone 'Africa/Johannesburg', 'YYYY-MM-DD') as day,
                     sum(e.standard_units_consumed) as units
                from public.usage_events e
               where e.company_id = cid and e.counts_toward_allowance
                 and e.created_at >= v_from and e.created_at < v_to
               group by 1) u),
    'recentChanges', (
      select coalesce(jsonb_agg(jsonb_build_object('action', a.action, 'targetType', a.target_type,
                                                   'at', a.created_at) order by a.created_at desc), '[]'::jsonb)
        from (select ae.action, ae.target_type, ae.created_at from public.audit_events ae
               where ae.company_id = cid
                 and (ae.action like 'document.%' or ae.action like 'invitation.%'
                      or ae.action like 'membership.%' or ae.action like 'company.%'
                      or ae.action like 'subscription.%' or ae.action like 'usage_block.%'
                      or ae.action like 'usage.%')
               order by ae.created_at desc
               limit 10) a)
  );
end
$$;

-- ── Platform owner functions (aggregate only) ────────────────────────────────

create or replace function app.platform_usage_overview(p_request_id text)
  returns table (
    company_id           uuid,
    name                 text,
    slug                 text,
    company_status       text,
    subscription_status  text,
    plan_code            text,
    plan_name            text,
    plan_version         integer,
    monthly_fee_zar      numeric,
    seat_cap             integer,
    seats_used           integer,
    pending_invites      integer,
    unit_allowance       integer,
    block_units          integer,
    units_used           numeric,
    cost_zar             numeric,
    has_overrides        boolean,
    period_start         timestamptz
  )
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid     uuid := app.require_platform_admin();
  v_from  timestamptz := app.usage_period_start(now());
  v_to    timestamptz := app.usage_period_end(now());
begin
  insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json, request_id)
    values (null, uid, 'platform.usage_viewed', 'company', '{}'::jsonb, left(p_request_id, 64));

  return query
    select c.id, c.name, c.slug, c.status, l.subscription_status, l.plan_code, l.plan_name, l.plan_version,
           l.monthly_fee_zar, l.seat_cap, sc.members, sc.pending_invites, l.unit_allowance,
           app.company_block_units(c.id, v_from),
           app.company_units_used(c.id, v_from, v_to),
           (select coalesce(sum(e.estimated_cost_zar), 0) from public.usage_events e
             where e.company_id = c.id and e.created_at >= v_from and e.created_at < v_to),
           (c.employee_limit is not null or c.monthly_ai_credit_limit is not null),
           v_from
      from public.companies c
     cross join lateral app.company_limits(c.id) l
     cross join lateral app.company_seat_counts(c.id) sc
     order by c.created_at desc, c.id;
end
$$;

create or replace function app.platform_set_subscription(
  p_company_id      uuid,
  p_plan_code       text,
  p_plan_version    integer,
  p_status          text,
  p_seat_override   integer,
  p_unit_override   integer,
  p_request_id      text
) returns void
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid     uuid := app.require_platform_admin();
  v_plan  public.plan_catalog%rowtype;
  v_cur   public.tenant_subscriptions%rowtype;
  v_from  text;
begin
  if p_status not in ('trial', 'active', 'past_due') then
    raise exception 'invalid subscription status' using errcode = 'OTST1';
  end if;
  if (p_seat_override is not null and p_seat_override < 0) or (p_unit_override is not null and p_unit_override < 0) then
    raise exception 'invalid override' using errcode = 'OTST1';
  end if;
  perform 1 from public.companies c where c.id = p_company_id for update;
  if not found then
    raise exception 'company not found' using errcode = 'OTNF1';
  end if;
  select * into v_plan from public.plan_catalog p
   where p.code = p_plan_code and p.version = p_plan_version and p.status in ('draft', 'active');
  if not found then
    raise exception 'plan not available' using errcode = 'OTPL1';
  end if;

  select * into v_cur from public.tenant_subscriptions s
   where s.company_id = p_company_id and s.status in ('trial', 'active', 'past_due')
   for update;

  if found and v_cur.plan_catalog_id = v_plan.id then
    update public.tenant_subscriptions s set status = p_status where s.id = v_cur.id;
  else
    if found then
      update public.tenant_subscriptions s set status = 'cancelled', cancelled_at = now() where s.id = v_cur.id;
      select p.code || ' v' || p.version into v_from from public.plan_catalog p where p.id = v_cur.plan_catalog_id;
    end if;
    insert into public.tenant_subscriptions (company_id, plan_catalog_id, status)
      values (p_company_id, v_plan.id, p_status);
  end if;

  update public.companies c
     set plan_code = v_plan.code, plan_version = v_plan.version,
         employee_limit = p_seat_override, monthly_ai_credit_limit = p_unit_override
   where c.id = p_company_id;

  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (p_company_id, uid, 'subscription.changed', 'company', p_company_id,
            jsonb_build_object('plan', v_plan.code || ' v' || v_plan.version, 'from', v_from, 'status', p_status,
                               'seatOverride', p_seat_override, 'unitOverride', p_unit_override),
            left(p_request_id, 64));
end
$$;

create or replace function app.platform_add_usage_block(
  p_company_id  uuid,
  p_blocks      integer,
  p_note        text,
  p_request_id  text
)
  returns table (id uuid, units integer, price_zar numeric, period_start timestamptz)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid     uuid := app.require_platform_admin();
  v_size  integer;
  v_price numeric;
  v_id    uuid;
  v_from  timestamptz := app.usage_period_start(now());
begin
  if p_blocks is null or p_blocks < 1 or p_blocks > 20 then
    raise exception 'invalid block count' using errcode = 'OTST1';
  end if;
  perform 1 from public.companies c where c.id = p_company_id;
  if not found then
    raise exception 'company not found' using errcode = 'OTNF1';
  end if;
  select l.block_size, l.block_price_zar into v_size, v_price from app.company_limits(p_company_id) l;
  if v_size is null or v_price is null then
    raise exception 'plan has no usage blocks' using errcode = 'OTPL1';
  end if;

  insert into public.usage_blocks (company_id, period_start, units, price_zar, granted_by, note)
    values (p_company_id, v_from, v_size * p_blocks, v_price * p_blocks,
            (select up.id from public.user_profiles up where up.id = uid), nullif(left(trim(p_note), 200), ''))
    returning public.usage_blocks.id into v_id;

  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (p_company_id, uid, 'usage_block.granted', 'usage_block', v_id,
            jsonb_build_object('units', v_size * p_blocks, 'priceZar', v_price * p_blocks), left(p_request_id, 64));

  return query select v_id, v_size * p_blocks, v_price * p_blocks, v_from;
end
$$;

create or replace function app.platform_list_usage_blocks(p_company_id uuid)
  returns table (
    id            uuid,
    period_start  timestamptz,
    units         integer,
    price_zar     numeric,
    status        text,
    note          text,
    created_at    timestamptz
  )
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_platform_admin();
begin
  return query
    select b.id, b.period_start, b.units, b.price_zar, b.status, b.note, b.created_at
      from public.usage_blocks b
     where b.company_id = p_company_id
     order by b.created_at desc
     limit 50;
end
$$;

create or replace function app.platform_void_usage_block(p_company_id uuid, p_block_id uuid, p_request_id text)
  returns void
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_platform_admin();
begin
  update public.usage_blocks b set status = 'void', voided_at = now()
   where b.company_id = p_company_id and b.id = p_block_id and b.status = 'active';
  if not found then
    raise exception 'block not found' using errcode = 'OTNF1';
  end if;
  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (p_company_id, uid, 'usage_block.voided', 'usage_block', p_block_id, '{}'::jsonb, left(p_request_id, 64));
end
$$;

-- Job queue health across all companies: counts and timestamps only.
create or replace function app.platform_health() returns jsonb
  language plpgsql stable security definer
  set search_path = ''
as $$
declare
  uid uuid := app.require_platform_admin();
begin
  return jsonb_build_object(
    'queued', (select count(*) from public.jobs j where j.status = 'queued'),
    'running', (select count(*) from public.jobs j where j.status = 'running'),
    'failedLast24h', (select count(*) from public.jobs j
                       where j.status = 'failed' and j.updated_at >= now() - interval '24 hours'),
    'deadLast24h', (select count(*) from public.jobs j
                     where j.status = 'dead' and j.updated_at >= now() - interval '24 hours'),
    'oldestQueuedSeconds', (select floor(extract(epoch from (now() - min(j.run_after))))::integer
                              from public.jobs j where j.status = 'queued' and j.run_after <= now()),
    'lastFinishedAt', (select max(j.finished_at) from public.jobs j)
  );
end
$$;

-- platform_create_company is unchanged: the companies triggers above give the new company its trial
-- subscription before the first-admin invitation (which needs a seat) is inserted.
