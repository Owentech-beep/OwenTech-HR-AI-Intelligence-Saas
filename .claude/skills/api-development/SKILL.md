---
name: api-development
description: Express + TypeScript conventions for OwenTech HR Intelligence — route/controller/service/repository layering, Zod validation, error envelope, idempotency, rate limits and API docs. Use when adding or changing any /api/v1 endpoint.
---

# API development

## When to use

Any new or changed endpoint under `/api/v1`, middleware, or service/repository code in `apps/api`.

## Files to inspect

- Technical spec §7 (API contract), §14 (errors/observability)
- `packages/shared/src/schemas/` (request/response Zod schemas)
- `apps/api/src/routes/`, `services/`, `repositories/`, `middleware/`

## Layering

`route` (HTTP wiring, auth/role guard) → `controller` (parse with shared Zod schema, call service, map result) → `service` (business rules, entitlements, audit) → `repository` (SQL, requires `TenantContext`).

## Workflow

1. Define request/response schemas in `packages/shared` first; frontend and API both import them.
2. Route: versioned `/api/v1/...`; middleware order: request ID → auth → tenant context → suspension check → role guard → rate limit → validation.
3. Validate body, params and query; reject unknown fields; enforce size limits.
4. Errors use the envelope `{ error: { code, message, requestId } }`; no stack traces to clients. Use stable `code` constants.
5. Mutations with side effects (approvals, usage, notifications) accept an `Idempotency-Key` header.
6. Write an audit event for consequential actions (role change, document activate/delete, request status change, plan change).
7. Log structured (`requestId`, `companyId` where safe, `durationMs`, `code`); never log Authorization/cookies/bodies.
8. Document the endpoint (OpenAPI or `docs/api.md`) with roles and error codes.

## Required tests

Supertest: happy path, validation failure, unauthenticated (401), wrong role (403), other tenant's ID (404), rate limit where applicable, idempotent retry where applicable.

## Completion criteria

Schemas shared, tests above pass, endpoint documented, audit events in place.
