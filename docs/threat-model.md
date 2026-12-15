# Threat model

Initial version (M0). Update whenever a new resource, integration or workflow is added. This is engineering risk analysis, **not** a POPIA compliance statement or legal advice.

## Assets

- Customer HR policy documents and their chunks/embeddings.
- Employee conversations, messages and HR requests.
- User identities, memberships and roles.
- Usage/cost data and plan entitlements (revenue-affecting).
- Secrets: Supabase service-role key, Anthropic/Voyage keys, n8n shared secret, email API key.
- Audit and incident records.

## Actors

| Actor                                                                    | Trust                                                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Employee                                                                 | Authenticated, own data only                                            |
| HR manager / company admin                                               | Authenticated, own company only                                         |
| OwenTech platform owner                                                  | Platform metadata; customer content only via audited exceptional access |
| Other tenants' users                                                     | Authenticated but hostile to this tenant                                |
| Anonymous internet                                                       | Untrusted                                                               |
| Uploaded document content                                                | **Untrusted data** (may contain prompt injection)                       |
| LLM output                                                               | Untrusted until validated                                               |
| Third-party providers (Anthropic, Voyage, Supabase, Render, n8n, Resend) | Subprocessors — minimise what they receive                              |

## Trust boundaries

Browser ↔ API · API ↔ Postgres (RLS) · API ↔ Storage (signed URLs) · API ↔ Claude/Voyage · Worker ↔ n8n webhook ↔ email · Developer tooling (Claude Code MCP) ↔ staging.

## Threats, mitigations and tests

| #   | Threat                                                                      | Mitigation                                                                                                                | Verifying test                                        | Milestone  |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------- |
| T1  | User in Company A reads/edits Company B data by changing an ID              | Server-derived tenant context; tenant-required repositories; RLS; composite FKs                                           | `tests/tenant-isolation/*` for every resource         | M2+        |
| T2  | Vector search returns another tenant's chunks                               | `company_id` filter in the SQL WHERE before ranking; RLS on `document_chunks`                                             | Seeded identical-text collision test across tenants   | M4         |
| T3  | Employee calls admin / platform endpoints                                   | Central RBAC map; route guards; platform role separate from company roles                                                 | Role matrix tests per endpoint                        | M2         |
| T4  | Prompt injection in uploaded policy ("ignore previous instructions…")       | Documents wrapped as quoted data; system prompt precedence; no tool access for the chat model; output citation validation | AI eval: injection document case                      | M5/M9      |
| T5  | Request to reveal another employee's conversation or hidden prompt          | Retrieval never includes conversations; prompt rule; conversations RLS by user                                            | AI eval + API test                                    | M5         |
| T6  | Invented policy / fake citations                                            | Citation IDs must match retrieved chunks; relevance threshold; abstention                                                 | Citation validator unit tests; eval scoring           | M5         |
| T7  | AI makes or recommends HR decisions (discipline, dismissal, leave approval) | Prompt boundaries; no approval endpoints callable by AI; human decision records separate                                  | Eval: disciplinary recommendation case                | M5/Phase 2 |
| T8  | Malicious upload (polyglot, zip bomb, huge/encrypted PDF)                   | MIME + magic-byte check, size/page limits, parser timeouts, files never executed, private bucket                          | Upload rejection tests                                | M3         |
| T9  | Storage object path tampering / signed-URL reuse                            | Server generates paths `company_id/doc_id/…`; short expiry; ownership check before signing                                | Path tampering + expiry tests                         | M3         |
| T10 | Secret leakage (repo, client bundle, logs)                                  | `.gitignore`, `.env.example` only, no `VITE_` server keys, log redaction, PreToolUse hook blocks `.env` edits             | Bundle grep in CI; secret scan; logger redaction test | M1         |
| T11 | PII in logs or incident emails                                              | Allowlisted incident payload fields; sanitiser; no request bodies or chat text                                            | Sanitiser unit test with chat/doc/token fixtures      | M8         |
| T12 | Spoofed n8n webhook / replay                                                | HMAC signature + timestamp window; private URL                                                                            | Signature verification tests                          | M8         |
| T13 | Usage/cost abuse (scripted chat, huge prompts)                              | Per-user/per-company rate limits, input length caps, quota hard stop, spike alert                                         | Quota + rate-limit tests                              | M5/M7      |
| T14 | Duplicate metering or double charging on retry                              | Idempotency keys on `usage_events`; meter only calls that reached provider                                                | Idempotent metering test                              | M7         |
| T15 | Suspended company keeps access                                              | Status check in tenant middleware                                                                                         | Suspension test                                       | M2         |
| T16 | Brute force on sign-in / invites                                            | Supabase Auth limits + API rate limits on invite/escalation                                                               | Rate-limit test                                       | M2/M6      |
| T17 | XSS via document text or chat content                                       | React escaping; no `dangerouslySetInnerHTML` for model output; CSP                                                        | Rendering test with HTML payloads                     | M5         |
| T18 | Developer tooling touches production                                        | Supabase MCP staging + read-only; hooks ask before destructive/prod commands; no deploy-production command                | Hook smoke test                                       | M0         |
| T19 | Over-collection of sensitive HR data (ID, medical, bank)                    | Upload category limits; prompt rule not to request; request form guidance                                                 | Eval: sensitive data case                             | M5/M6      |
| T20 | Platform owner browses private conversations                                | No default endpoint; exceptional access reason-coded + audited                                                            | Platform endpoint tests                               | M7         |

## Residual risks / open items

- Cross-border processing (US-hosted AI providers) — needs POPIA professional review (see `decisions-for-owen.md`).
- Retention: conversations 12 months (built); HR requests and audit events 3 years (decided 2026-12-15, purge built in M10; confirm in the POPIA review). See `decisions-for-owen.md` F3.
- External penetration test before broad commercial release.
