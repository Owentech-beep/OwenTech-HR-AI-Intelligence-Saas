# M3 plan — Private storage and document ingestion

Status: **approved by Owen (2026-12-12), all proposed defaults accepted; UI uses the 21st design direction**.
Source: `docs/implementation-roadmap.md` M3, Technical Spec §5 (`knowledge_documents`, `document_chunks`), §7
(knowledge API), §8.1 (ingestion), §12 (upload security), §13 (jobs), ADR-006/007.

## 1. Request in one sentence

Let company admins and HR managers upload PDF/DOCX policy documents into private, tenant-isolated storage,
where a background worker safely extracts the text and splits it into chunks ready for embedding in M4.

## 2. Scope verdict

**In scope (M3):** `knowledge_documents`, `document_chunks` (vector column created, left empty), `jobs` queue,
private Storage bucket, signed uploads, file validation, PDF/DOCX extraction, chunking, versions, archive,
worker process, audit, minimal Documents page, tenant-isolation tests.

**Out of scope:** embeddings and retrieval (M4), anything AI (M5), employees viewing or downloading documents,
OCR for scanned PDFs, malware scanning, permanent deletion of files (waits for retention decision C6),
platform-owner support access to documents.

## 3. User stories

1. As a **company admin or HR manager**, I want to upload a PDF or DOCX policy so it joins my company's knowledge base.
2. As an **admin/HR manager**, I want to see each document's status and a plain-language failure reason.
3. As an **admin/HR manager**, I want to replace a document with a new version so old text never stays live.
4. As an **admin/HR manager**, I want to archive a document so it is no longer used.

## 4. Acceptance criteria

**Upload**

- `POST /knowledge/documents` (title, category, file name, MIME type, size, optional effective dates) creates a
  document in status `uploading` and returns a signed upload URL for a **server-chosen** path
  `{company_id}/{document_id}/v{n}/{random}.{pdf|docx}`. Client-sent paths or company ids are rejected/ignored.
- Declared size > limit (default 10 MB) → `413`; MIME/extension not PDF/DOCX → `400 VALIDATION_FAILED`.
- The bucket itself also enforces the size limit and MIME allowlist.
- `POST /knowledge/documents/:id/ingest` after upload: the object must exist with an allowed size, else `409`.
  Moves `uploading → queued` and enqueues exactly one job (idempotency key per document). Repeating it is a no-op.

**Worker / validation**

- File signature must match the declared type (`%PDF-` or a ZIP with `word/document.xml`). `.docm`
  (macro-enabled), encrypted, corrupt, oversize, > 300 pages, zip bombs (declared uncompressed > 50 MB or
  ratio > 100:1, ZIP64, > 2,000 entries) → `failed` with an admin-readable reason.
- No extractable text (scanned PDF) → `failed`: "no extractable text (scanned documents aren't supported yet)".
- Valid South African ID numbers found (13 digits, valid date, Luhn checksum) → `failed`: "appears to contain
  South African ID numbers — remove personal information and upload again" (CLAUDE.md non-negotiable 3).
- Lifecycle `uploading → queued → processing → active | failed`; `archived` from any state.
- Transient failures (storage/network) retry 3 times with backoff (30 s, 2 min, 8 min), then the job is `dead`
  and the document `failed` ("couldn't be processed after several attempts — upload it again").
- A crashed worker's job is picked up again when its lease expires; a job is never processed by two workers at once.

**Chunks**

- Empty pages and repeated header/footer lines are removed; page numbers (PDF) and section headings (both) kept.
- Chunks target 500–800 estimated tokens (≈4 characters/token until M4's real counts) with ~80 tokens overlap.
- Chunk text is untrusted data: never logged, never executed, never used as instructions.

**Versions and archive**

- `POST /knowledge/documents/:id/versions` creates version n+1 in the same document group. While a version of
  that group is queued/processing → `409`. An abandoned `uploading` version is marked failed and replaced.
- When the new version becomes active, **in one transaction** the previous active version is archived and its
  chunks deleted. At most one active version per group (unique index).
- `DELETE /knowledge/documents/:id` archives the whole group: every version archived, chunks deleted, pending
  jobs cancelled. Files stay in private storage (retention decision C6).

**Roles and isolation**

- Only `company_admin` and `hr_manager` (`knowledge.read`, `knowledge.manage`); others `403`.
- Company A cannot list, read, ingest, replace, update or archive Company B's documents via path, query, body or
  header; B's documents look exactly like non-existent ones (`404`).
- RLS on all three tables. The API role cannot insert chunks or mark documents active; only the worker role can.

**Audit** (ids/status only, never text): `document.upload_created`, `document.ingest_requested`,
`document.version_created`, `document.updated`, `document.archived`, `document.activated`,
`document.ingest_failed`.

## 5. Data model

- `knowledge_documents`: spec columns + `document_group_id`, `original_file_name`, `sha256`, `page_count`,
  `failure_code`, `failure_reason`, `archived_at`. Status adds `uploading`.
- `document_chunks`: spec columns, `embedding extensions.vector(1024)` nullable (filled in M4).
- `jobs`: `type`, `idempotency_key` (unique per company), `payload_json`, `status`
  (`queued|running|succeeded|failed|dead|cancelled`), `attempts`, `max_attempts`, `run_after`, `locked_until`,
  `locked_by`, `last_error_code`, `correlation_id`.
- New role `app_worker` (no login, no BYPASSRLS) for the worker. `app.claim_next_job()` is the only
  cross-tenant access, a SECURITY DEFINER function executable by `app_worker` only.
- Private bucket `hr-knowledge-private` (10 MB, PDF/DOCX MIME allowlist), no storage policies (no browser access
  except the one-path signed upload URL).

## 6. API (all under `/api/v1`, tenant routes)

`GET /knowledge/documents` · `POST /knowledge/documents` · `GET /knowledge/documents/:id` ·
`PATCH /knowledge/documents/:id` · `DELETE /knowledge/documents/:id` · `POST /knowledge/documents/:id/ingest` ·
`POST /knowledge/documents/:id/versions`. Uploads limited per company (60/hour).

Worker: `apps/api/src/worker.ts` (`npm run dev:worker`; `npm run dev` now starts api + worker + web).

## 7. UI

Documents page (admin/HR only) in the 21st/Corbel direction: list with status badges and failure reasons,
upload form, replace version, archive. Built from in-repo components (ADR-010, no shadcn).

## 8. Decisions (Owen, 2026-12-12) — all defaults accepted

1. Parsers: `unpdf` (PDF) and `mammoth` (DOCX).
2. Limits: 10 MB and 300 pages per file, configurable (`KNOWLEDGE_MAX_UPLOAD_MB`, `KNOWLEDGE_MAX_PAGES`).
3. Old versions/archived files: file kept in storage, chunks deleted.
4. Sensitive-data guard: fail documents containing valid SA ID numbers.
5. UI: minimal Documents page using the 21st design direction.
6. ADR-006 (1024-dim Voyage embeddings) and ADR-007 (Postgres jobs) accepted.

## 9. Risks

- Supabase signed upload URLs are valid ~2 hours (not configurable); mitigated by one server-chosen path per
  URL, bucket limits and server re-validation before processing.
- No malware scanning: files are parsed only, never executed or served to other users in M3.
- Parser denial of service: size/page/zip limits plus a per-job extraction timeout; parsing runs in the
  separate worker process, never in the API.
