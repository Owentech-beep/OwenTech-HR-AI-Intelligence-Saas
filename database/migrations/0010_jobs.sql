-- 0010 Postgres-backed job queue (ADR-007, Technical Spec §13).
--
-- Every job: idempotency key (unique per company), status, attempt count, bounded retries with run_after
-- backoff, a lease (locked_until) so a crashed worker's job is picked up again, a dead-letter state, a safe
-- error code (never a message or stack trace) and a correlation id.
-- Jobs are tenant rows (company_id not null) protected by RLS; the only cross-tenant read is
-- app.claim_next_job() in 0011.
-- Safe to re-run: create-if-missing only.

create table if not exists public.jobs (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies (id),
  type             text not null check (type ~ '^[a-z_]+(\.[a-z_]+)+$' and char_length(type) <= 64),
  idempotency_key  text not null check (char_length(idempotency_key) between 1 and 200),
  payload_json     jsonb not null default '{}'::jsonb check (jsonb_typeof(payload_json) = 'object'),
  status           text not null default 'queued'
                     check (status in ('queued', 'running', 'succeeded', 'failed', 'dead', 'cancelled')),
  attempts         integer not null default 0 check (attempts >= 0),
  max_attempts     integer not null default 3 check (max_attempts between 1 and 20),
  run_after        timestamptz not null default now(),
  locked_until     timestamptz,
  locked_by        text check (locked_by is null or char_length(locked_by) <= 100),
  last_error_code  text check (last_error_code is null or last_error_code ~ '^[a-z_]{1,64}$'),
  correlation_id   text check (correlation_id is null or char_length(correlation_id) <= 64),
  finished_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint jobs_company_idempotency_key unique (company_id, idempotency_key),
  constraint jobs_company_id_id_key unique (company_id, id)
);

create index if not exists jobs_queued_run_after_idx on public.jobs (run_after) where status = 'queued';
create index if not exists jobs_running_lease_idx on public.jobs (locked_until) where status = 'running';
create index if not exists jobs_company_status_idx on public.jobs (company_id, status);

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgname = 'jobs_touch_updated_at' and tgrelid = 'public.jobs'::regclass
  ) then
    create trigger jobs_touch_updated_at before update on public.jobs
      for each row execute function app.touch_updated_at();
  end if;
end
$$;
