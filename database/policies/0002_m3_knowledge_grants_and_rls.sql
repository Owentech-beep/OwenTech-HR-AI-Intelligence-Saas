-- M3 grants and Row Level Security for the knowledge base and job queue (ADR-004, ADR-007).
--
-- Same rules as 0001: RLS enabled and FORCED; every policy is keyed on app.current_company_id(), which is
-- NULL when unset, so nothing matches (fail closed). Supabase's PostgREST roles get nothing.
--
-- Who may do what (on top of the status guard trigger in migration 0011):
--   app_api    (user requests): read documents/chunks/jobs of the current company; create documents in
--              `uploading`; edit title/category/dates; request ingestion (enqueue a job); archive (delete
--              chunks, cancel queued jobs). It can NOT insert chunks or set a document active.
--   app_worker (background jobs): read and process documents of the job's company; write chunks; update its
--              own job; append audit events with no actor (system action). It can NOT create documents.
-- Safe to re-run: revoke/grant are idempotent; policies are dropped and recreated (no data is touched).

revoke all on table public.knowledge_documents, public.document_chunks, public.jobs
from public, anon, authenticated, service_role;

alter table public.knowledge_documents enable row level security;
alter table public.knowledge_documents force row level security;
alter table public.document_chunks     enable row level security;
alter table public.document_chunks     force row level security;
alter table public.jobs                enable row level security;
alter table public.jobs                force row level security;

-- ── knowledge_documents ──────────────────────────────────────────────────────

grant select on public.knowledge_documents to app_api, app_worker;
grant insert (
  id, company_id, document_group_id, title, category, version, status, storage_object_path, mime_type,
  original_file_name, file_size_bytes, effective_from, effective_to, uploaded_by
) on public.knowledge_documents to app_api;
grant update (title, category, effective_from, effective_to, status, failure_code, failure_reason, archived_at)
  on public.knowledge_documents to app_api;
grant update (status, sha256, page_count, failure_code, failure_reason, archived_at)
  on public.knowledge_documents to app_worker;

drop policy if exists knowledge_documents_tenant_select on public.knowledge_documents;
create policy knowledge_documents_tenant_select on public.knowledge_documents
  for select to app_api, app_worker using (company_id = app.current_company_id());

drop policy if exists knowledge_documents_tenant_insert on public.knowledge_documents;
create policy knowledge_documents_tenant_insert on public.knowledge_documents
  for insert to app_api with check (
    company_id = app.current_company_id()
    and status = 'uploading'
    and uploaded_by = app.current_user_id()
  );

drop policy if exists knowledge_documents_tenant_update on public.knowledge_documents;
create policy knowledge_documents_tenant_update on public.knowledge_documents
  for update to app_api, app_worker
  using (company_id = app.current_company_id())
  with check (company_id = app.current_company_id());

-- ── document_chunks ──────────────────────────────────────────────────────────

grant select, delete on public.document_chunks to app_api;
grant select, delete on public.document_chunks to app_worker;
grant insert (company_id, document_id, chunk_index, content_text, page_number, section_title, token_count)
  on public.document_chunks to app_worker;

drop policy if exists document_chunks_tenant_select on public.document_chunks;
create policy document_chunks_tenant_select on public.document_chunks
  for select to app_api, app_worker using (company_id = app.current_company_id());

drop policy if exists document_chunks_tenant_delete on public.document_chunks;
create policy document_chunks_tenant_delete on public.document_chunks
  for delete to app_api, app_worker using (company_id = app.current_company_id());

drop policy if exists document_chunks_worker_insert on public.document_chunks;
create policy document_chunks_worker_insert on public.document_chunks
  for insert to app_worker with check (company_id = app.current_company_id());

-- ── jobs ─────────────────────────────────────────────────────────────────────

grant select on public.jobs to app_api, app_worker;
grant insert (company_id, type, idempotency_key, payload_json, correlation_id) on public.jobs to app_api;
grant update (status, finished_at) on public.jobs to app_api;
grant update (status, run_after, locked_until, locked_by, last_error_code, finished_at)
  on public.jobs to app_worker;

drop policy if exists jobs_tenant_select on public.jobs;
create policy jobs_tenant_select on public.jobs
  for select to app_api, app_worker using (company_id = app.current_company_id());

drop policy if exists jobs_api_insert on public.jobs;
create policy jobs_api_insert on public.jobs
  for insert to app_api with check (company_id = app.current_company_id() and status = 'queued');

-- The API may only cancel jobs that have not started.
drop policy if exists jobs_api_cancel on public.jobs;
create policy jobs_api_cancel on public.jobs
  for update to app_api
  using (company_id = app.current_company_id() and status = 'queued')
  with check (company_id = app.current_company_id() and status = 'cancelled');

drop policy if exists jobs_worker_update on public.jobs;
create policy jobs_worker_update on public.jobs
  for update to app_worker
  using (company_id = app.current_company_id())
  with check (company_id = app.current_company_id());

-- ── audit_events: the worker appends system events (no actor) for the job's company only ──

grant insert on public.audit_events to app_worker;

drop policy if exists audit_events_worker_insert on public.audit_events;
create policy audit_events_worker_insert on public.audit_events
  for insert to app_worker with check (
    company_id is not null
    and company_id = app.current_company_id()
    and actor_user_id is null
  );
