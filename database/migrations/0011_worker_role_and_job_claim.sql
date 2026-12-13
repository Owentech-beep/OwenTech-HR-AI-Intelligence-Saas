-- 0011 Worker role, job claiming and document status guard (M3 plan §5, ADR-007).
--
-- app_worker is the runtime role of the background worker (apps/api/src/worker.ts). Like app_api it cannot
-- log in, owns nothing and has no BYPASSRLS. The worker connects with the same restricted login
-- (app_api_login, migration 0007) and runs `SET LOCAL ROLE app_worker`. Splitting the roles means:
--   * the user-facing API (app_api) can never write chunks or mark a document active;
--   * the worker can never create documents, invitations or memberships.
-- Each job is processed inside its own company's context (app.company_id), so RLS applies to the worker
-- exactly as it does to the API. The single cross-tenant step, picking the next job, is
-- app.claim_next_job(): SECURITY DEFINER, EXECUTE for app_worker only, returns one job's routing fields.
--
-- Error codes raised:
--   OTKD1  attempt to change an immutable knowledge_documents column
--   OTKD2  status transition not allowed for this role
--
-- Safe to re-run: create-if-missing roles, create-or-replace functions, idempotent grants.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_worker') then
    create role app_worker nologin noinherit nobypassrls nosuperuser nocreatedb nocreaterole noreplication;
  end if;
end
$$;

do $$
begin
  if exists (
    select 1 from pg_roles
    where rolname = 'app_worker' and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)
  ) then
    raise exception 'app_worker exists with unsafe attributes; fix the role by hand, then re-run';
  end if;
end
$$;

-- The worker's login (app_api_login) and the migration owner (integration tests) may switch into it.
grant app_worker to app_api_login;
do $$
begin
  execute format('grant app_worker to %I', current_user);
end
$$;

grant usage on schema app to app_worker;
grant usage on schema public to app_worker;
grant execute on function app.current_company_id() to app_worker;
grant execute on function app.current_user_id() to app_worker;

-- ── Status guard ─────────────────────────────────────────────────────────────
-- Defence in depth behind the column grants: which status changes each runtime role may make.
--   app_api    : uploading → queued | failed; anything → archived (archive a document group)
--   app_worker : queued → processing | failed; processing → active | failed | queued (retry);
--                active → archived (superseded by a newer version)
-- archived is terminal for everyone. Identity columns never change.

create or replace function app.knowledge_documents_guard() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if new.id <> old.id or new.company_id <> old.company_id or new.document_group_id <> old.document_group_id
     or new.version <> old.version or new.storage_object_path <> old.storage_object_path
     or new.mime_type <> old.mime_type or new.created_at <> old.created_at then
    raise exception 'knowledge document identity columns are immutable' using errcode = 'OTKD1';
  end if;

  if old.status = 'archived' and new.status <> 'archived' then
    raise exception 'archived documents cannot change status' using errcode = 'OTKD2';
  end if;

  if new.status = old.status then
    return new;
  end if;

  if current_user = 'app_api' then
    if not ((old.status = 'uploading' and new.status in ('queued', 'failed')) or new.status = 'archived') then
      raise exception 'status change not allowed' using errcode = 'OTKD2';
    end if;
  elsif current_user = 'app_worker' then
    if not (
      (old.status = 'queued' and new.status in ('processing', 'failed'))
      or (old.status = 'processing' and new.status in ('active', 'failed', 'queued'))
      or (old.status = 'active' and new.status = 'archived')
    ) then
      raise exception 'status change not allowed' using errcode = 'OTKD2';
    end if;
  end if;
  return new;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'knowledge_documents_status_guard' and tgrelid = 'public.knowledge_documents'::regclass
  ) then
    create trigger knowledge_documents_status_guard before update on public.knowledge_documents
      for each row execute function app.knowledge_documents_guard();
  end if;
end
$$;

-- ── Job claiming ─────────────────────────────────────────────────────────────
-- Picks the oldest runnable job of the given types (FOR UPDATE SKIP LOCKED, so concurrent workers never get
-- the same job), takes a lease and counts the attempt. A job whose lease expired on its final attempt is
-- handed back with exhausted = true (attempts not incremented) so the worker can dead-letter it inside the
-- company's context. Jobs of suspended/cancelled companies wait. Returns routing fields only.

create or replace function app.claim_next_job(p_worker text, p_types text[], p_lease_seconds integer)
  returns table (
    job_id uuid,
    job_company_id uuid,
    job_type text,
    job_payload jsonb,
    job_attempts integer,
    job_max_attempts integer,
    job_correlation_id text,
    job_exhausted boolean
  )
  language plpgsql volatile security definer
  set search_path = ''
as $$
declare
  r public.jobs%rowtype;
begin
  if p_worker is null or char_length(p_worker) not between 1 and 100 then
    raise exception 'invalid worker id' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds not between 30 and 3600 then
    raise exception 'invalid lease' using errcode = '22023';
  end if;

  select j.* into r
  from public.jobs j
  join public.companies c on c.id = j.company_id
  where j.type = any (p_types)
    and ((j.status = 'queued' and j.run_after <= now())
         or (j.status = 'running' and j.locked_until < now()))
    and c.status not in ('suspended', 'cancelled')
  order by j.run_after, j.created_at
  limit 1
  for update of j skip locked;

  if not found then
    return;
  end if;

  if r.attempts >= r.max_attempts then
    update public.jobs j
       set status = 'running',
           locked_until = now() + make_interval(secs => p_lease_seconds),
           locked_by = p_worker
     where j.id = r.id;
    return query select r.id, r.company_id, r.type, r.payload_json, r.attempts, r.max_attempts,
                        r.correlation_id, true;
    return;
  end if;

  update public.jobs j
     set status = 'running',
         attempts = r.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         locked_by = p_worker
   where j.id = r.id;

  return query select r.id, r.company_id, r.type, r.payload_json, r.attempts + 1, r.max_attempts,
                      r.correlation_id, false;
end
$$;

revoke all on function app.claim_next_job(text, text[], integer) from public;
grant execute on function app.claim_next_job(text, text[], integer) to app_worker;
