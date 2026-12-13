# M4 plan — Embeddings and tenant-filtered retrieval

Status: **approved by Owen (2026-12-13), all recommendations accepted.**
Source: `docs/implementation-roadmap.md` M4, Technical Spec §8.1 (steps 8–11), §8.2 (steps 4–7), §8.4, ADR-006.

## 1. Request in one sentence

Give every chunk of an active document a Voyage embedding and add a search that finds the most relevant
passages for a question, only ever from the asking company's active documents, and returns nothing when no
passage is relevant enough.

## 2. Scope verdict

**In scope (M4):** `EmbeddingProvider` adapter (Voyage), embedding during ingestion, backfill of documents already
active, hybrid retrieval (pgvector + Postgres full-text) with a relevance threshold, admin-only "Test search"
panel, tenant-isolation tests, retrieval spot-check script.

**Out of scope:** chat, prompts, citations, Claude (M5); usage metering and quotas (M5/M6); vector index (see §8).

## 3. User stories

1. As an **admin/HR manager**, I want uploaded documents to become searchable automatically.
2. As an **admin/HR manager**, I want to try a question and see which passages of our documents match, so I can
   check the documents cover what employees will ask.
3. As the **M5 assistant**, I need the most relevant passages from the asking company's active documents only,
   or nothing when the evidence is weak.

## 4. Acceptance criteria

**Ingestion**

- The worker embeds every chunk with Voyage (`input_type: "document"`, `output_dimension: 1024`), in batches of at
  most 128 texts, and rejects any vector that is not exactly 1024 numbers.
- A document becomes `active` only when all its chunks are stored WITH embeddings, in one transaction (as in M3).
- Voyage 429/5xx/timeouts retry inside the adapter (1 s, 2 s, 4 s), then the job's backoff (30 s, 2 min, 8 min);
  finally the document fails: "The search index couldn't be built. Try again later."
- Each chunk stores `embedding_model`. Voyage receives chunk text only (no title, file name, company or user).
  Logs carry counts and token totals only.
- The worker refuses to start without `VOYAGE_API_KEY` (Owen, 2026-12-13).

**Backfill**

- Migration 0013 queues one `document.embed` job per active document that has chunks without embeddings. The
  worker embeds those chunks in place; the document's status does not change.

**Retrieval**

- `search(ctx, query, { category?, limit? })` embeds the query (`input_type: "query"`) and runs ONE SQL statement
  with `company_id = <ctx company>` and `status = 'active'` in the WHERE clause, under RLS as `app_api`.
- Excluded: other companies, non-active documents, documents outside their effective dates, chunks without an
  embedding.
- Ranking: reciprocal rank fusion (k = 60) of the vector ranking (cosine distance) and the keyword ranking
  (`ts_rank_cd`, any-word match, section titles weighted higher).
- Threshold: a passage is returned only if its cosine similarity ≥ `KNOWLEDGE_MIN_SIMILARITY` (calibrated with the
  spot-check). Nothing above the threshold → empty result (M5 will abstain).
- Query: 2–500 characters. Not stored, not logged, not audited (it may contain personal details).

**API and UI**

- `POST /api/v1/knowledge/search` (`knowledge.read`: company admins and HR managers), 120 searches per company per
  hour. Voyage unavailable or not configured → `503`.
- Documents page: "Test search" panel (admin/HR only) showing matching passages with document, page, section
  and match score.

## 5. Data model

- Migration `0013_knowledge_embeddings.sql`: `document_chunks.embedding_model text`, generated
  `content_tsv tsvector` (section title weight A, text weight B) + GIN index, backfill jobs.
- Policy `0003_m4_embedding_grants.sql`: `USAGE` on schema `extensions` for `app_api` and `app_worker`; `app_worker`
  may INSERT and UPDATE only `embedding` and `embedding_model` (UPDATE policy scoped to its company).

## 6. API

`POST /knowledge/search` → `{ results: [{ chunkId, documentId, documentTitle, category, version, pageNumber,
sectionTitle, snippet, similarity, keywordMatch }], threshold }`.

## 7. UI

"Test search" card on the Documents page, built from in-repo components (ADR-010).

## 8. Decisions (Owen, 2026-12-13)

1. Worker refuses to start without a Voyage key.
2. Admin-only "Test search" panel (in addition to `npm run knowledge:spot-check`).
3. Migrations 0013 + policy 0003 approved.
4. No vector index yet: exact search within one company is fast at pilot scale and never misses results; an
   approximate (HNSW) index combined with a company filter can silently drop matches. Revisit when measured
   (ADR-006 note).

## 9. Risks

- Policy text goes to Voyage (US): cross-border processing needs the POPIA review already listed in the threat
  model. Only chunk text is sent; M3 rejects documents with SA ID numbers. Owen to opt out of training in the
  Voyage dashboard if offered.
- Threshold too high → too many abstentions; too low → weak evidence. Spot-check sets it; M5 evals refine it.
- Cost: ~20k tokens per 30-page handbook at $0.02/M tokens (first 200M tokens free).
