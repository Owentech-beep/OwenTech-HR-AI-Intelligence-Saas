-- 0012 Private Storage bucket for HR knowledge documents (M3 plan §5, Technical Spec §8.1/§12).
--
-- * public = false: objects are never served without a signed URL.
-- * The bucket itself enforces the upload cap (10 MB) and the PDF/DOCX MIME allowlist, in addition to the
--   API's checks and the worker's file-signature checks.
-- * No storage.objects policies are created for this bucket: browsers (anon/authenticated) cannot list,
--   read or write it. The only browser access is the one-object signed upload URL the API creates with the
--   server-only service-role key for a path it chose ("<company_id>/<document_id>/v<n>/<random>.<ext>").
-- * KNOWLEDGE_MAX_UPLOAD_MB in the API may be lower than this cap, never higher (the bucket would refuse).
--
-- Skipped on a plain Postgres without Supabase Storage. Safe to re-run: upsert of the bucket settings only.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'hr-knowledge-private',
      'hr-knowledge-private',
      false,
      10485760,
      array[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ]
    )
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end
$$;
