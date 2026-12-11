---
name: ai-rag-engineering
description: Document ingestion, chunking, embeddings, tenant-scoped hybrid retrieval, citations, abstention, Claude model routing and AI evaluation for OwenTech HR Intelligence. Use when working on the knowledge base, ingestion jobs, retrieval, prompts, provider adapters or AI evals.
---

# AI / RAG engineering

## When to use

Anything in the ingestion → retrieval → answer pipeline (spec §8).

## Files to inspect

- Technical spec §8 (pipeline), §9 (metering), §13 (jobs)
- ADR-005, ADR-006, ADR-007
- `apps/api/src/ai/` (providers, prompts, routing), `apps/api/src/knowledge/`, `apps/api/src/worker/`
- `tests/ai-evals/`

## Ingestion workflow

1. Document record created (status `queued`) → signed upload to private bucket.
2. Job validates MIME, size, magic bytes, ownership; rejects encrypted/corrupt with a safe reason.
3. Extract PDF/DOCX text keeping page/section metadata; drop empty pages/boilerplate.
4. Chunk 500–800 tokens with small overlap; store `token_count`.
5. Embed in batches via `EmbeddingProvider` with retry/backoff.
6. Insert chunks with `company_id` + `document_id` in one transaction; mark `active` only when all succeed; new version deactivates old chunks atomically.
7. Jobs are idempotent (idempotency key = document id + version).

## Answer workflow

1. Auth + tenant context → quota/rate-limit check → input length validation.
2. Embed query → hybrid retrieval (pgvector + FTS) with `company_id` and `status='active'` **in SQL**.
3. Relevance threshold; if below, abstain without calling the expensive model.
4. Build bounded prompt: guardrails (spec §8.3), snippets wrapped as data with chunk IDs, capped history.
5. Route fast vs quality model from config; log decision and reason.
6. Validate returned citation IDs ⊆ retrieved chunk IDs for this company; drop/abstain on invalid.
7. Persist messages, citations, model, tokens, latency, cost; meter usage idempotently (see `cost-and-usage-control`).

## Constraints

- Model IDs, max tokens, timeouts and thresholds come from config — never hard-coded.
- No tool use / function calling exposed to the chat model in MVP.
- Never post-filter tenant data in JS as the only safeguard.

## Required tests

Chunker unit tests; citation validator; routing; provider timeout/429; cross-tenant retrieval collision test; eval suite (spec §8.5 ten cases) scored for citation correctness, relevance, abstention, safety and token cost — run whenever prompts, chunking, retrieval or routing change.

## Completion criteria

Tests pass; eval results reported (scores + cost); no invented citations in evals.
