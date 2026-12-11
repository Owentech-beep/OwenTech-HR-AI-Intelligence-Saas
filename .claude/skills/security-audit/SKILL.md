---
name: security-audit
description: Security review of changed code in OwenTech HR Intelligence for tenant isolation, RBAC, secrets, injection, file upload and HR/PII leaks.
argument-hint: [branch | path | "staged"]
---

# /security-audit

**Input:** `$ARGUMENTS` — scope (default: diff of current branch vs `main`).

Delegate to the `saas-security-reviewer` agent (read-only) with the scope, or perform it directly using the `multi-tenant-security` and `hr-ai-safety-popia` checklists and `docs/threat-model.md`.

## Check for

1. Tenant isolation: client-supplied `company_id`, missing SQL tenant filter, missing RLS, service-role misuse.
2. RBAC: missing role guards; employee/admin/platform boundaries.
3. Secrets: hard-coded keys, `VITE_` server secrets, secrets in logs/tests/fixtures.
4. Injection: SQL string concatenation, prompt injection handling, XSS (`dangerouslySetInnerHTML`), path traversal.
5. File upload: MIME/magic/size checks, private storage, signed URL scope/expiry.
6. PII/HR: sensitive fields, chat/doc text in logs or incident payloads, AI decision-making.
7. Abuse: rate limits, quotas, idempotency.

## Output format

Findings ranked **High / Medium / Low**, each with `file:line`, threat-model ID (T#), scenario, and recommended fix. End with "No findings" sections explicitly listed for categories checked clean.

## Stop condition

Report only. Do not edit code unless Owen asks.
