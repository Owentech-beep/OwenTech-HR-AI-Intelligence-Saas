-- 0009 Knowledge base: documents and chunks (M3 plan §5, Technical Spec §5, ADR-006).
--
-- * Every row carries company_id; chunks reference their document through the composite key
--   (company_id, document_id), so a chunk can never point at another company's document.
-- * storage_object_path is checked against the row itself: it must start with "<company_id>/<id>/", so a
--   tampered path can never name another company's (or another document's) object.
-- * document_chunks.embedding is created now with the fixed dimension of voyage-4-lite (1024, ADR-006) and
--   stays NULL until M4 adds embeddings. No vector index yet (M4).
-- * Status transitions are enforced per database role by a trigger (app.knowledge_documents_guard), on top
--   of the column grants and RLS policies in database/policies/0002_m3_knowledge_grants_and_rls.sql.
-- Safe to re-run: create-if-missing only. Nothing here drops or rewrites data.

create extension if not exists vector with schema extensions;

create table if not exists public.knowledge_documents (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references public.companies (id),
  document_group_id    uuid not null,
  title                text not null check (char_length(title) between 2 and 200),
  category             text not null check (category in (
                         'employee_handbook', 'leave_policy', 'onboarding_guide', 'working_hours_policy',
                         'code_of_conduct', 'benefits_overview', 'hr_faq', 'other')),
  version              integer not null check (version between 1 and 10000),
  status               text not null default 'uploading'
                         check (status in ('uploading', 'queued', 'processing', 'active', 'failed', 'archived')),
  storage_object_path  text not null,
  mime_type            text not null check (mime_type in (
                         'application/pdf',
                         'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  original_file_name   text not null check (char_length(original_file_name) between 1 and 255),
  file_size_bytes      bigint not null check (file_size_bytes > 0),
  sha256               text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  page_count           integer check (page_count is null or page_count >= 0),
  failure_code         text check (failure_code is null or failure_code ~ '^[a-z_]{1,64}$'),
  failure_reason       text check (failure_reason is null or char_length(failure_reason) <= 300),
  effective_from       date,
  effective_to         date,
  uploaded_by          uuid references public.user_profiles (id) on delete set null,
  archived_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint knowledge_documents_company_id_id_key unique (company_id, id),
  constraint knowledge_documents_group_version_key unique (company_id, document_group_id, version),
  constraint knowledge_documents_path_key unique (storage_object_path),
  constraint knowledge_documents_path_shape check (
    storage_object_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/v[0-9]{1,5}/[0-9a-f]{32}\.(pdf|docx)$'
    and split_part(storage_object_path, '/', 1) = company_id::text
    and split_part(storage_object_path, '/', 2) = id::text
  ),
  constraint knowledge_documents_dates check (
    effective_from is null or effective_to is null or effective_to >= effective_from
  )
);

-- At most one active version per document group: retrieval can never see two versions of one policy.
create unique index if not exists knowledge_documents_one_active_per_group
  on public.knowledge_documents (company_id, document_group_id) where status = 'active';
create index if not exists knowledge_documents_company_status_idx
  on public.knowledge_documents (company_id, status, updated_at desc);
create index if not exists knowledge_documents_company_group_idx
  on public.knowledge_documents (company_id, document_group_id);

create table if not exists public.document_chunks (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies (id),
  document_id    uuid not null,
  chunk_index    integer not null check (chunk_index >= 0),
  content_text   text not null check (char_length(content_text) between 1 and 20000),
  embedding      extensions.vector(1024),
  page_number    integer check (page_number is null or page_number > 0),
  section_title  text check (section_title is null or char_length(section_title) <= 300),
  token_count    integer not null check (token_count > 0),
  created_at     timestamptz not null default now(),
  constraint document_chunks_document_fk foreign key (company_id, document_id)
    references public.knowledge_documents (company_id, id) on delete cascade,
  constraint document_chunks_document_index_key unique (document_id, chunk_index)
);
create index if not exists document_chunks_company_document_idx
  on public.document_chunks (company_id, document_id);

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'knowledge_documents_touch_updated_at' and tgrelid = 'public.knowledge_documents'::regclass
  ) then
    create trigger knowledge_documents_touch_updated_at before update on public.knowledge_documents
      for each row execute function app.touch_updated_at();
  end if;
end
$$;
