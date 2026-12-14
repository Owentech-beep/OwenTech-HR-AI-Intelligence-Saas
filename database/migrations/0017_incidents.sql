-- 0017 Incident outbox and alerts (M8; Technical Spec §5, §10; ADR-007, ADR-008; threat model T11, T12).
-- Plan: docs/plans/m8-incident-alerts.md (approved by Owen 2026-12-14).
--
-- How it fits together:
--   1. Code calls app.record_incident(event_type, detail_code, correlation_id, company_id). Callers cannot
--      choose severity or write text: both come from the incident_event_types catalogue.
--   2. Repeats of the same fingerprint update ONE open incident (occurrence_count, a counting window).
--   3. When the window reaches the type's threshold, an allowlisted payload is queued in notification_outbox
--      in the SAME transaction. At most one follow-up per renotify_seconds while it continues.
--   4. The worker's notifier claims outbox rows (FOR UPDATE SKIP LOCKED + lease), posts them to n8n with an
--      HMAC signature, and reports back with app.finish_outbox: sent, retry with backoff, or dead_letter.
--   5. Platform admins list, resolve (note required, audited) and re-send dead-lettered alerts.
-- Incidents are OwenTech's operational data: no tenant role can read them (policy 0007 grants functions only).
--
-- SQLSTATEs: OTIN1 invalid incident input (unknown event type, free-text detail code, bad note).
-- Safe to re-run: create-if-missing, create-or-replace and on-conflict seeds only.

-- ── Catalogue ───────────────────────────────────────────────────────────────

create table if not exists public.incident_event_types (
  event_type        text primary key check (event_type ~ '^[a-z_]+(\.[a-z_]+)+$' and char_length(event_type) <= 64),
  service           text not null check (service ~ '^[a-z_]{1,32}$'),
  severity          text not null check (severity in ('info', 'warning', 'error', 'critical')),
  safe_summary      text not null check (char_length(safe_summary) between 1 and 200),
  threshold         integer not null check (threshold between 1 and 1000),
  window_seconds    integer not null check (window_seconds between 1 and 86400),
  -- null = never send a follow-up for an open incident (one alert per episode)
  renotify_seconds  integer check (renotify_seconds is null or renotify_seconds >= 60),
  -- true = the company id is part of the fingerprint and the payload (tenant-specific problems only)
  per_company       boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

insert into public.incident_event_types
  (event_type, service, severity, safe_summary, threshold, window_seconds, renotify_seconds, per_company)
values
  ('api.unhandled_error', 'api', 'error',
   'The API returned repeated internal errors (HTTP 500).', 5, 300, 3600, false),
  ('ai.chat_provider_failed', 'ai', 'error',
   'The AI chat provider (Claude) is failing repeatedly: errors, rate limits or timeouts.', 5, 600, 3600, false),
  ('ai.embedding_job_dead', 'worker', 'warning',
   'A document embedding job failed after all its retries.', 1, 3600, 3600, false),
  ('knowledge.ingest_failed', 'worker', 'warning',
   'Documents are repeatedly failing to process.', 3, 1800, 3600, false),
  ('storage.unavailable', 'api', 'error',
   'File storage is failing for uploads or downloads.', 3, 600, 3600, false),
  ('email.delivery_dead', 'worker', 'warning',
   'An email could not be delivered after all its retries.', 1, 3600, 3600, false),
  ('usage.cost_guardrail', 'usage', 'warning',
   'A company''s AI cost this month is above 20% of its monthly fee.', 1, 86400, null, true),
  ('usage.allowance_exhausted', 'usage', 'info',
   'A company has used 100% of this month''s AI allowance.', 1, 86400, null, true),
  ('security.tenant_mismatch', 'security', 'critical',
   'Repeated requests for a company the signed-in user does not belong to.', 10, 600, 3600, false),
  ('alerts.simulation', 'ops', 'warning',
   'Test incident from npm run simulate:incident. No action needed.', 1, 60, null, false)
on conflict (event_type) do nothing;

-- ── Incidents ───────────────────────────────────────────────────────────────

create table if not exists public.system_incidents (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid references public.companies (id),
  fingerprint        text not null check (char_length(fingerprint) <= 200),
  severity           text not null check (severity in ('info', 'warning', 'error', 'critical')),
  service            text not null check (service ~ '^[a-z_]{1,32}$'),
  event_type         text not null references public.incident_event_types (event_type),
  detail_code        text check (detail_code is null or detail_code ~ '^[a-z0-9_.]{1,64}$'),
  safe_summary       text not null check (char_length(safe_summary) <= 200),
  correlation_id     text check (correlation_id is null or correlation_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  status             text not null default 'new'
                       check (status in ('new', 'notifying', 'notified', 'retrying', 'dead_letter', 'resolved')),
  occurrence_count   integer not null default 1 check (occurrence_count >= 1),
  window_started_at  timestamptz not null default now(),
  window_count       integer not null default 1 check (window_count >= 1),
  last_alerted_at    timestamptz,
  first_seen_at      timestamptz not null default now(),
  last_seen_at       timestamptz not null default now(),
  resolved_at        timestamptz,
  resolved_by        uuid,
  resolution_note    text check (resolution_note is null or char_length(resolution_note) between 1 and 300),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- One open incident per fingerprint; a new occurrence after "resolved" starts a new incident.
create unique index if not exists system_incidents_open_fingerprint_idx
  on public.system_incidents (fingerprint) where status <> 'resolved';
create index if not exists system_incidents_last_seen_idx on public.system_incidents (last_seen_at desc);

-- ── Outbox ──────────────────────────────────────────────────────────────────

create table if not exists public.notification_outbox (
  id               uuid primary key default gen_random_uuid(),
  incident_id      uuid not null references public.system_incidents (id),
  destination      text not null default 'n8n_incident_webhook' check (destination in ('n8n_incident_webhook')),
  payload_json     jsonb not null check (jsonb_typeof(payload_json) = 'object'),
  status           text not null default 'pending'
                     check (status in ('pending', 'sent', 'failed', 'dead_letter', 'cancelled')),
  attempt_count    integer not null default 0 check (attempt_count >= 0),
  max_attempts     integer not null default 8 check (max_attempts between 1 and 20),
  next_attempt_at  timestamptz not null default now(),
  locked_until     timestamptz,
  locked_by        text check (locked_by is null or char_length(locked_by) <= 100),
  last_error_safe  text check (last_error_safe is null or last_error_safe ~ '^[a-z0-9_]{1,64}$'),
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists notification_outbox_due_idx
  on public.notification_outbox (next_attempt_at) where status in ('pending', 'failed');
create index if not exists notification_outbox_incident_idx on public.notification_outbox (incident_id, created_at desc);

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'incident_event_types_touch_updated_at') then
    create trigger incident_event_types_touch_updated_at before update on public.incident_event_types
      for each row execute function app.touch_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'system_incidents_touch_updated_at') then
    create trigger system_incidents_touch_updated_at before update on public.system_incidents
      for each row execute function app.touch_updated_at();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'notification_outbox_touch_updated_at') then
    create trigger notification_outbox_touch_updated_at before update on public.notification_outbox
      for each row execute function app.touch_updated_at();
  end if;
end
$$;

-- ── Recording (API and worker) ─────────────────────────────────────────────

-- Retry delay after a failed delivery attempt: 2, 4, 8 … 128 minutes (8 attempts ≈ 4 hours in all).
create or replace function app.incident_backoff_seconds(p_attempt integer) returns integer
  language sql immutable
  set search_path = ''
as $$
  select (120 * power(2, greatest(least(p_attempt, 8), 1) - 1))::integer
$$;

-- The only way incidents are written. Returns the open incident's id.
create or replace function app.record_incident(
  p_event_type text, p_detail_code text, p_correlation_id text, p_company_id uuid)
  returns uuid
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  et      public.incident_event_types%rowtype;
  inc     public.system_incidents%rowtype;
  v_cid   uuid;
  v_corr  text;
  v_fp    text;
  v_due   boolean;
begin
  select * into et from public.incident_event_types t where t.event_type = p_event_type;
  if not found then
    raise exception 'unknown incident event type' using errcode = 'OTIN1';
  end if;
  if p_detail_code is not null and p_detail_code !~ '^[a-z0-9_.]{1,64}$' then
    raise exception 'detail code must be a short code' using errcode = 'OTIN1';
  end if;
  -- A malformed correlation id is dropped, never stored or sent.
  v_corr := case when p_correlation_id ~ '^[A-Za-z0-9._:-]{1,64}$' then p_correlation_id end;
  -- The company id is kept only for tenant-specific event types, and only if the company exists.
  v_cid := case when et.per_company then (select c.id from public.companies c where c.id = p_company_id) end;
  if et.per_company and v_cid is null then
    raise exception 'this incident type needs a company' using errcode = 'OTIN1';
  end if;

  v_fp := et.service || ':' || et.event_type || ':' || coalesce(p_detail_code, '-')
          || coalesce(':' || v_cid::text, '');

  -- Serialise concurrent reports of the same problem so they update one row.
  perform pg_advisory_xact_lock(hashtextextended('incident:' || v_fp, 0));

  select * into inc from public.system_incidents i
   where i.fingerprint = v_fp and i.status <> 'resolved'
   for update;

  if not found then
    insert into public.system_incidents
      (company_id, fingerprint, severity, service, event_type, detail_code, safe_summary, correlation_id)
    values (v_cid, v_fp, et.severity, et.service, et.event_type, p_detail_code, et.safe_summary, v_corr)
    returning * into inc;
  else
    update public.system_incidents i set
      occurrence_count = i.occurrence_count + 1,
      window_count = case when now() - i.window_started_at > make_interval(secs => et.window_seconds)
                          then 1 else i.window_count + 1 end,
      window_started_at = case when now() - i.window_started_at > make_interval(secs => et.window_seconds)
                               then now() else i.window_started_at end,
      last_seen_at = now(),
      correlation_id = coalesce(v_corr, i.correlation_id)
     where i.id = inc.id
     returning * into inc;
  end if;

  v_due := inc.window_count >= et.threshold
           and (inc.last_alerted_at is null
                or (et.renotify_seconds is not null
                    and now() - inc.last_alerted_at >= make_interval(secs => et.renotify_seconds)))
           and not exists (select 1 from public.notification_outbox o
                            where o.incident_id = inc.id and o.status in ('pending', 'failed'));

  if v_due then
    -- Allowlisted fields only (T11). The notifier adds environment, dashboard link and send time.
    insert into public.notification_outbox (incident_id, payload_json)
    values (inc.id, jsonb_build_object(
      'incidentId', inc.id,
      'shortId', left(inc.id::text, 8),
      'fingerprint', inc.fingerprint,
      'severity', inc.severity,
      'service', inc.service,
      'eventType', inc.event_type,
      'detailCode', inc.detail_code,
      'summary', inc.safe_summary,
      'companyId', inc.company_id,
      'occurrenceCount', inc.occurrence_count,
      'firstSeenAt', inc.first_seen_at,
      'lastSeenAt', inc.last_seen_at,
      'correlationId', inc.correlation_id,
      'followUp', inc.last_alerted_at is not null));
    update public.system_incidents i set last_alerted_at = now(), status = 'notifying' where i.id = inc.id;
  end if;

  return inc.id;
end
$$;

-- ── Notifier (worker) ──────────────────────────────────────────────────────

-- Claims the next due alert with a lease and counts the attempt. Two workers never get the same row.
create or replace function app.claim_outbox(p_worker_id text, p_lease_seconds integer)
  returns table (id uuid, incident_id uuid, payload_json jsonb, attempt_count integer, max_attempts integer)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  r public.notification_outbox%rowtype;
begin
  select * into r from public.notification_outbox o
   where o.status in ('pending', 'failed')
     and o.next_attempt_at <= now()
     and (o.locked_until is null or o.locked_until < now())
   order by o.next_attempt_at
   limit 1
   for update skip locked;
  if not found then
    return;
  end if;
  update public.notification_outbox o set
    attempt_count = o.attempt_count + 1,
    locked_until = now() + make_interval(secs => greatest(least(p_lease_seconds, 600), 10)),
    locked_by = left(p_worker_id, 100)
   where o.id = r.id;
  return query select r.id, r.incident_id, r.payload_json, r.attempt_count + 1, r.max_attempts;
end
$$;

-- Records a delivery result: sent, retry later (backoff), or dead_letter after the last attempt.
-- Returns the new outbox status.
create or replace function app.finish_outbox(p_id uuid, p_ok boolean, p_error_code text)
  returns text
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  r        public.notification_outbox%rowtype;
  v_status text;
  v_err    text := case when p_error_code ~ '^[a-z0-9_]{1,64}$' then p_error_code else 'unknown' end;
begin
  select * into r from public.notification_outbox o where o.id = p_id for update;
  if not found or r.status not in ('pending', 'failed') then
    return coalesce(r.status, 'missing');
  end if;

  if p_ok then
    v_status := 'sent';
    update public.notification_outbox o
       set status = 'sent', sent_at = now(), locked_until = null, last_error_safe = null
     where o.id = r.id;
  elsif r.attempt_count >= r.max_attempts then
    v_status := 'dead_letter';
    update public.notification_outbox o
       set status = 'dead_letter', locked_until = null, last_error_safe = v_err
     where o.id = r.id;
  else
    v_status := 'failed';
    update public.notification_outbox o
       set status = 'failed', locked_until = null, last_error_safe = v_err,
           next_attempt_at = now() + make_interval(secs => app.incident_backoff_seconds(r.attempt_count))
     where o.id = r.id;
  end if;

  update public.system_incidents i
     set status = case v_status when 'sent' then 'notified' when 'failed' then 'retrying' else 'dead_letter' end
   where i.id = r.incident_id and i.status <> 'resolved';
  return v_status;
end
$$;

-- ── Platform admins ────────────────────────────────────────────────────────

create or replace function app.platform_list_incidents(p_status text)
  returns table (
    id                uuid,
    company_id        uuid,
    company_name      text,
    severity          text,
    service           text,
    event_type        text,
    detail_code       text,
    safe_summary      text,
    correlation_id    text,
    status            text,
    occurrence_count  integer,
    first_seen_at     timestamptz,
    last_seen_at      timestamptz,
    resolved_at       timestamptz,
    resolution_note   text,
    alert_status      text,
    alert_attempts    integer,
    alert_next_at     timestamptz,
    alert_error       text
  )
  language plpgsql stable security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := app.require_platform_admin();
begin
  if p_status not in ('open', 'resolved', 'all') then
    raise exception 'status must be open, resolved or all' using errcode = 'OTIN1';
  end if;
  return query
  select i.id, i.company_id, c.name, i.severity, i.service, i.event_type, i.detail_code, i.safe_summary,
         i.correlation_id, i.status, i.occurrence_count, i.first_seen_at, i.last_seen_at, i.resolved_at,
         i.resolution_note, o.status, o.attempt_count, o.next_attempt_at, o.last_error_safe
    from public.system_incidents i
    left join public.companies c on c.id = i.company_id
    left join lateral (
      select o.status, o.attempt_count, o.next_attempt_at, o.last_error_safe
        from public.notification_outbox o where o.incident_id = i.id
       order by o.created_at desc limit 1
    ) o on true
   where p_status = 'all'
      or (p_status = 'open' and i.status <> 'resolved')
      or (p_status = 'resolved' and i.status = 'resolved')
   order by (i.status = 'resolved'),
            case i.severity when 'critical' then 0 when 'error' then 1 when 'warning' then 2 else 3 end,
            i.last_seen_at desc
   limit 200;
end
$$;

create or replace function app.platform_resolve_incident(p_id uuid, p_note text, p_request_id text)
  returns void
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid    uuid := app.require_platform_admin();
  v_note text := btrim(p_note);
  inc    public.system_incidents%rowtype;
begin
  if v_note is null or char_length(v_note) not between 1 and 300 then
    raise exception 'a note of 1-300 characters is required' using errcode = 'OTIN1';
  end if;
  update public.system_incidents i
     set status = 'resolved', resolved_at = now(), resolved_by = uid, resolution_note = v_note
   where i.id = p_id and i.status <> 'resolved'
   returning * into inc;
  if not found then
    raise exception 'open incident not found' using errcode = 'OTNF1';
  end if;
  -- An alert still waiting to go out would only announce a problem that has just been closed.
  update public.notification_outbox o set status = 'cancelled', locked_until = null
   where o.incident_id = inc.id and o.status in ('pending', 'failed');
  -- The note stays on the incident (OwenTech only); the audit entry carries codes, not text.
  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (null, uid, 'incident.resolved', 'system_incident', inc.id,
            jsonb_build_object('severity', inc.severity, 'eventType', inc.event_type),
            left(p_request_id, 64));
end
$$;

-- Sends a dead-lettered alert again (fresh attempts).
create or replace function app.platform_retry_alert(p_incident_id uuid, p_request_id text)
  returns void
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  uid  uuid := app.require_platform_admin();
  v_id uuid;
begin
  select o.id into v_id from public.notification_outbox o
    join public.system_incidents i on i.id = o.incident_id
   where o.incident_id = p_incident_id and o.status = 'dead_letter' and i.status <> 'resolved'
   order by o.created_at desc limit 1
   for update of o;
  if v_id is null then
    raise exception 'no undelivered alert for this incident' using errcode = 'OTNF1';
  end if;
  update public.notification_outbox o
     set status = 'pending', attempt_count = 0, next_attempt_at = now(), locked_until = null, last_error_safe = null
   where o.id = v_id;
  update public.system_incidents i set status = 'notifying' where i.id = p_incident_id;
  insert into public.audit_events (company_id, actor_user_id, action, target_type, target_id, metadata_json, request_id)
    values (null, uid, 'incident.alert_retried', 'system_incident', p_incident_id, '{}'::jsonb,
            left(p_request_id, 64));
end
$$;

-- Job queue and alert delivery health across all companies: counts and timestamps only.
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
    'lastFinishedAt', (select max(j.finished_at) from public.jobs j),
    'alerts', jsonb_build_object(
      'pending', (select count(*) from public.notification_outbox o where o.status = 'pending'),
      'retrying', (select count(*) from public.notification_outbox o where o.status = 'failed'),
      'deadLetter', (select count(*) from public.notification_outbox o where o.status = 'dead_letter'),
      'oldestPendingSeconds', (select floor(extract(epoch from (now() - min(o.created_at))))::integer
                                 from public.notification_outbox o where o.status in ('pending', 'failed')),
      'openIncidents', (select count(*) from public.system_incidents i where i.status <> 'resolved'),
      'lastSentAt', (select max(o.sent_at) from public.notification_outbox o)
    )
  );
end
$$;

-- ── M7 usage hooks: 100% reached, and AI cost above the 20% guardrail ───────

-- Same as 0016, plus two incident reports (one per company per month each: the month is the detail code).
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
  v_fee    numeric;
  v_cost   numeric;
  v_t      smallint;
  v_new    integer;
  v_admins uuid[];
  v_period text := to_char(app.usage_period_start(now()) at time zone 'Africa/Johannesburg', 'YYYY-MM');
  v_month  text := 'month_' || replace(v_period, '-', '_');
begin
  select l.unit_allowance + app.company_block_units(cid, v_from), l.monthly_fee_zar
    into v_total, v_fee from app.company_limits(cid) l;
  v_used := app.company_units_used(cid, v_from, v_to);

  -- Cost guardrail (plan decision 2026-12-14): estimated provider cost above 20% of the monthly fee.
  if coalesce(v_fee, 0) > 0 then
    select coalesce(sum(e.estimated_cost_zar), 0) into v_cost from public.usage_events e
     where e.company_id = cid and e.created_at >= v_from and e.created_at < v_to;
    if v_cost * 100 > v_fee * 20 then
      begin  -- an alerting problem must never undo the usage warning
        perform app.record_incident('usage.cost_guardrail', v_month, p_request_id, cid);
      exception when others then null;
      end;
    end if;
  end if;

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
        if v_t = 100 then
          begin
            perform app.record_incident('usage.allowance_exhausted', v_month, p_request_id, cid);
          exception when others then null;
          end;
        end if;
        threshold := v_t;
        return next;
      end if;
    end if;
  end loop;
end
$$;
