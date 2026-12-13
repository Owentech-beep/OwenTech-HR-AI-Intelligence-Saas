-- 0003 M4 grants and RLS for embeddings (M4 plan §5).
--
-- * Both runtime roles need USAGE on schema `extensions` to use the pgvector type and its operators. USAGE lets
--   them resolve names in the schema; it grants no access to any table.
-- * app_worker may write ONLY embedding and embedding_model: on insert (new chunks arrive with their vectors) and
--   on update (backfill / re-embedding), and only rows of its current company (UPDATE policy below).
-- * app_api stays read-only on document_chunks (select/delete from policy 0002); it never writes vectors.
-- Safe to re-run: grants are idempotent, the policy is dropped and recreated.

grant usage on schema extensions to app_api, app_worker;

grant insert (embedding, embedding_model) on public.document_chunks to app_worker;
grant update (embedding, embedding_model) on public.document_chunks to app_worker;

drop policy if exists document_chunks_worker_update on public.document_chunks;
create policy document_chunks_worker_update on public.document_chunks
  for update to app_worker
  using (company_id = app.current_company_id())
  with check (company_id = app.current_company_id());
