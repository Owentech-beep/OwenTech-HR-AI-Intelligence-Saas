-- 0021 Retention for HR requests and audit events (M10 plan §4.9 and §6, docs/decisions-for-owen.md F3).
-- Approved by Owen 2026-12-17: a scheduled worker job deletes
--   * HR requests closed more than HR_REQUEST_RETENTION_MONTHS ago (default 36), with their comments;
--   * audit events written more than AUDIT_RETENTION_MONTHS ago (default 36).
-- 36 months matches the Basic Conditions of Employment Act's record-keeping period; POPIA s14 says no longer
-- than needed. Both functions refuse anything under 36 months, so a typo can't delete recent records.
--
-- Kept on purpose:
--   * Requests that aren't closed, however old.
--   * The request's linked conversation: deleting the request releases it, and the M9 conversation retention
--     (0018, 12 months of inactivity) removes it. It is years past that by then.
--   * usage_events (billing history, no request link) and audit rows younger than the limit.
--   * Each run writes one audit row per company with counts only (company_id null for platform-wide events).
--
-- audit_events stays append-only: the trigger from 0003 now allows exactly one kind of DELETE, inside
-- app.purge_expired_audit_events (which sets a transaction-local flag) and only for rows older than 36 months,
-- a floor the trigger checks itself. No role gains a privilege on the table; UPDATE is still always refused.
--
-- Additive only: two indexes, two worker-only functions and a narrower trigger function. Safe to re-run.

create index if not exists hr_requests_closed_at_idx
  on public.hr_requests (closed_at) where status = 'closed';
create index if not exists audit_events_created_idx on public.audit_events (created_at);

-- ── Audit trigger: one narrow exception for the purge ───────────────────────────────────────────────────────

create or replace function app.audit_events_immutable() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  -- Only app.purge_expired_audit_events sets this flag, for its own transaction, and even then only rows
  -- older than 36 months may go. The floor here doesn't depend on any caller's input.
  if tg_op = 'DELETE'
     and current_setting('app.audit_purge', true) = 'on'
     and old.created_at < now() - interval '36 months' then
    return old;
  end if;
  raise exception 'audit_events is append-only' using errcode = 'P0001';
end
$$;

-- ── HR requests ─────────────────────────────────────────────────────────────────────────────────────────────

-- Deletes up to p_batch_size HR requests closed more than p_retention_months ago (oldest first), with their
-- comments, and returns per company how many requests and comments were deleted. Rows locked by another worker
-- are skipped. Raises 22023 for a retention outside 36..120 months.
create or replace function app.purge_expired_hr_requests(p_retention_months integer, p_batch_size integer)
  returns table (company_id uuid, requests integer, comments integer)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  v_batch  integer := greatest(least(coalesce(p_batch_size, 200), 1000), 1);
  v_ids    uuid[];
begin
  if p_retention_months is null or p_retention_months < 36 or p_retention_months > 120 then
    raise exception 'retention months must be between 36 and 120' using errcode = '22023';
  end if;

  select coalesce(array_agg(x.id), '{}') into v_ids
  from (
    select r.id
    from public.hr_requests r
    where r.status = 'closed'
      and r.closed_at < now() - make_interval(months => p_retention_months)
    order by r.closed_at
    limit v_batch
    for update of r skip locked
  ) x;

  if cardinality(v_ids) = 0 then
    return;
  end if;

  -- Comments and their requests go in one statement: the foreign keys are checked at its end.
  return query
  with dc as (
    delete from public.hr_request_comments c where c.request_id = any (v_ids) returning c.company_id
  ), dr as (
    delete from public.hr_requests r where r.id = any (v_ids) returning r.company_id
  ), per_company as (
    select dr.company_id, count(*)::integer as requests from dr group by dr.company_id
  ), per_company_comments as (
    select dc.company_id, count(*)::integer as comments from dc group by dc.company_id
  ), audit as (
    insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json)
    select p.company_id, null, 'requests.expired', 'hr_request',
           jsonb_build_object(
             'requests', p.requests,
             'comments', coalesce(pc.comments, 0),
             'retentionMonths', p_retention_months)
    from per_company p
    left join per_company_comments pc on pc.company_id = p.company_id
    returning 1
  )
  select p.company_id, p.requests, coalesce(pc.comments, 0)
  from per_company p
  left join per_company_comments pc on pc.company_id = p.company_id;
end
$$;

-- ── Audit events ────────────────────────────────────────────────────────────────────────────────────────────

-- Deletes up to p_batch_size audit events written more than p_retention_months ago (oldest first) and returns
-- per company (null = platform-wide) how many were deleted. Raises 22023 for a retention outside 36..120
-- months. The trigger above refuses any row younger than 36 months whatever is passed here.
create or replace function app.purge_expired_audit_events(p_retention_months integer, p_batch_size integer)
  returns table (company_id uuid, events integer)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  v_batch  integer := greatest(least(coalesce(p_batch_size, 500), 5000), 1);
begin
  if p_retention_months is null or p_retention_months < 36 or p_retention_months > 120 then
    raise exception 'retention months must be between 36 and 120' using errcode = '22023';
  end if;

  perform set_config('app.audit_purge', 'on', true);

  return query
  with doomed as (
    select a.id
    from public.audit_events a
    where a.created_at < now() - make_interval(months => p_retention_months)
    order by a.created_at
    limit v_batch
    for update of a skip locked
  ), deleted as (
    delete from public.audit_events a using doomed d where a.id = d.id returning a.company_id
  ), per_company as (
    select deleted.company_id, count(*)::integer as events from deleted group by deleted.company_id
  ), audit as (
    insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json)
    select p.company_id, null, 'audit.events_expired', 'audit_event',
           jsonb_build_object('events', p.events, 'retentionMonths', p_retention_months)
    from per_company p
    returning 1
  )
  select p.company_id, p.events from per_company p;

  perform set_config('app.audit_purge', 'off', true);
end
$$;
