# OwenTech HR Intelligence — Claude Build Workflow & SaaS Cost Model

**Version:** 0.2  
**Prepared:** 11 December 2026  
**Currency:** South African rand (ZAR), unless stated otherwise  
**Companion documents:** `OwenTech_HR_Assistant_PRD.md` and `OwenTech_HR_Assistant_Technical_Spec.md`

---

# Part A — Product and business assumptions

This is a premium SaaS pricing hypothesis, not a guarantee of sales or profit. It is designed to move OwenTech from selling a low-priced chatbot to selling measurable HR operational value.

1. **Product positioning:** OwenTech HR Intelligence is an AI-powered HR operations platform. The first release is the secure AI knowledge assistant, HR request portal, usage controls and operational dashboard. Onboarding, human-approved leave routing, document acknowledgements, manager tools and integrations are phased additions.
2. **Target customer:** initial focus on South African organisations with approximately 50–500 employees in manufacturing, logistics, hospitality, retail groups and franchises. Validate the strongest vertical through buyer interviews.
3. **Commercial model:** monthly subscription per company, employee-seat limits, included AI interaction units, one-time onboarding fee, separately scoped custom work and paid usage blocks.
4. **Architecture:** multi-tenant React/Vite/TypeScript frontend, Node/Express/TypeScript API, Supabase Postgres/storage, Claude API, Voyage embeddings, Render hosting and n8n internal incident alerts.
5. **Claude Code subscription costs are separate from runtime Claude API costs.** The former is a software-development expense; the latter is a variable cost of serving customers.
6. **n8n is internal operations tooling only.** It receives sanitised application incident webhooks and emails OwenTech. Customer-facing workflows remain in the product's own domain services.
7. All pricing, provider costs and FX rates are planning inputs. Re-check provider pricing, taxes, contract terms and exchange rates before purchase or launch.

## A1. Proposed premium pricing

| Plan | Monthly fee | Employee seats | Included standard AI units/month | One-time onboarding |
|---|---:|---:|---:|---:|
| Essential | **R2,999** | Up to 50 | 1,000 | **R7,500** |
| Professional | **R7,500** | Up to 150 | 3,000 | **R15,000** |
| Business | **R15,000** | Up to 500 | 7,500 | **R30,000** |
| Enterprise | **R25,000–R60,000+** | Contracted | Contracted | Custom |

### Feature positioning by plan

- **Essential:** AI HR assistant, company knowledge base with citations, employee HR request portal, basic ticket queue, email notifications and basic HR operations dashboard.
- **Professional:** Essential plus guided onboarding workflows, leave-request routing to a human manager/HR approver, department/location segmentation, ticket priority/assignment and advanced workload analytics.
- **Business:** Professional plus multi-branch administration, document acknowledgements, manager assistant, configurable workflows and broader integration options.
- **Enterprise:** contracted seat/usage limits, SSO and advanced integrations where scoped, migration, audit/reporting requirements and negotiated support/availability arrangements.

The roadmap in the PRD controls release order. Do not build all future plan features into the MVP. Do not advertise features until they exist, pass tests and are enabled in the customer's plan.

### Onboarding and additional services

Onboarding fees cover standard workspace setup, initial policy-document configuration, user import, HR contacts, administrator training and go-live assistance. Extensive migrations, policy writing, custom API integrations, WhatsApp/SMS usage and bespoke workflow development are quoted separately.

Proposed additional usage: **R599 per 1,000 standard AI interaction units**. One unit is a budgeting reference modelled on around 5,000 input tokens and 1,000 output tokens under a blended model mix. Actual provider tokens/cost determine usage units; long-context or stronger-model responses can consume multiple units. Paid overage must be explicitly enabled and displayed to the customer.

Proposed business-hours first-response targets (not resolution guarantees): Essential — 2 business days; Professional — 1 business day; Business — 8 business hours; Enterprise — negotiated. Do not publish an SLA until OwenTech has the staffing and operating policy to honour it.

## A2. Why the product must justify premium pricing

Current public South African HR-software offers include substantially lower entry-level pricing. The proposed OwenTech pricing is therefore not for a basic chatbot or employee-record database. It must be supported by a wider operational outcome: fewer repetitive HR queries, structured request handling, reduced onboarding administration, workflow routing, useful analytics, reliable integrations and accountable customer support.

Before signing customers at list price, interview buyers and run 2–3 paid or discounted design-partner pilots. Capture each customer's baseline: recurring HR requests, handling time, onboarding admin time, average response time and existing outsourced/admin costs.

Use this customer-value calculation:

`Monthly value evidenced = HR admin hours avoided × customer's loaded hourly labour cost + other separately verified savings.`

Do not promise savings that have not been measured. If a buyer cannot see a clear operational or financial benefit, refine the product or target segment rather than relying on sales language.

---

# Part B — Operating cost estimate

All figures below are planning estimates, not supplier quotes. The exchange rates supplied by the currency source on 11 December 2026 are **US$1 = R17.4699** and **€1 = R18.9276**.

## B1. Shared monthly infrastructure

| Service | Planning configuration | Supplier price | Approx. ZAR/month | Notes |
|---|---|---:|---:|---|
| Render API service | 1 CPU / 2 GB RAM | US$25 | R437 | Recommended initial production-pilot compute. A separate worker or larger service may add cost. |
| Supabase | Pro, first production project | US$25 | R437 | Includes the paid-plan compute credit for one Micro instance; extra projects/compute and overages cost more. |
| n8n Cloud | Starter, annual billing | €20 | R379 | 2,500 workflow executions/month; annual prepayment is €240, approximately R4,543 at the planning FX rate. |
| Resend | Pro | US$20 | R349 | 50,000 transactional emails/month at the current public tier. |
| **Production-pilot base** | | | **R1,602/month** | Before extra staging project, domain, storage/egress overage, worker, monitoring add-ons and tax. |

A lean pilot could temporarily use Render's US$7 compute and Resend Free, reducing the shared cost to about **R938/month**, but the 512 MB service and 100-email/day limit should not be assumed suitable for a sustained commercial workload.

Supabase Pro is listed from US$25/month and includes 100 GB file storage and 250 GB egress allowances at the current public plan. Additional projects require their own compute, so a separate staging project can add cost (the current Micro compute reference is around US$10/month before credits/other plan effects). Model the staging environment explicitly before production.

### Contingency reserve

Add a 20% reserve to the production-pilot shared base:

- Base shared infrastructure: approximately R1,602/month.
- 20% reserve: approximately R320/month.
- **Budget envelope: approximately R1,922/month.**

This is not a substitute for a cash buffer, backups, independent monitoring or a security review.

### Costs not included

- Domain, mailbox and business administration.
- Separate staging project/worker, extra compute, database growth, high availability, backup add-ons or storage/egress overages.
- Sentry/log management or other monitoring beyond the basic allowance.
- WhatsApp/SMS, payment processing, integration partner fees and customer-specific API usage.
- Security audit, penetration test, POPIA/legal advice, insurance, accounting and tax.
- Sales/customer acquisition, onboarding time and support labour.
- OwenTech development time and Claude Code subscription used to build the software.

## B2. Claude API usage estimate

The model uses the published base rates checked on 11 December 2026 for prompts up to 100,000 tokens:

| Model | Input per 1M tokens | Output per 1M tokens |
|---|---:|---:|
| Claude Haiku 5.5 | US$0.10 | US$0.50 |
| Claude Sonnet 5.5 | US$2.00 | US$10.00 |

Illustrative standard interaction: **5,000 input tokens and 1,000 output tokens**. Real cost varies with retrieved policy text, conversation history, model routing, caching, retries and actual prompt/output sizes.

- Haiku interaction: approximately US$0.001 = **R0.017**.
- Sonnet interaction: approximately US$0.020 = **R0.349**.
- Blended example (70% Haiku / 30% Sonnet): approximately US$0.0067 = **R0.117 per standard interaction**.

### Estimated AI cost by plan allowance

| Plan | Standard units/month | Blended base AI estimate | 3× internal budget envelope |
|---|---:|---:|---:|
| Essential | 1,000 | R117 | R351 |
| Professional | 3,000 | R351 | R1,053 |
| Business | 7,500 | R878 | R2,634 |

The 3× envelope is a conservative internal budget factor for model-mix variation, larger prompts, retries and estimation error; it is not a statement that the provider will charge exactly this amount. It does not replace token-level metering. Embeddings, document extraction, storage, email and messaging are accounted separately. Recalculate using the actual chosen Voyage model and the current rate before launch.

### Cost controls

- Store actual input/output token usage, provider, model, latency and provider cost per request.
- Convert actual provider cost into weighted standard interaction units using a versioned internal rate.
- Cap retrieved context, conversation history and model output.
- Route routine questions to Haiku; reserve Sonnet for cases where evaluation shows a material quality benefit.
- Warn at 80% and 100% of allowance; stop calls at the hard limit unless paid overage or upgrade is explicitly enabled.
- Alert OwenTech when per-company AI cost crosses the configured plan guardrail or an abnormal usage spike appears.
- Use prompt caching and batch processing where appropriate and supported, but do not rely on theoretical savings in pricing promises.

## B3. Ten-customer revenue and cost scenario

Illustrative mix: 2 Essential, 6 Professional and 2 Business customers.

### Monthly recurring revenue

| Plan | Customers | Fee | Monthly revenue |
|---|---:|---:|---:|
| Essential | 2 | R2,999 | R5,998 |
| Professional | 6 | R7,500 | R45,000 |
| Business | 2 | R15,000 | R30,000 |
| **Total** | **10** | | **R80,998/month** |

Annualised recurring revenue at this run rate is **R971,976**. This is revenue arithmetic, not a sales forecast.

### AI budget envelope

- Essential: 2 × R351 = R702.
- Professional: 6 × R1,053 = R6,318.
- Business: 2 × R2,634 = R5,268.
- **Total internal AI budget envelope: R12,288/month.**

### Illustrative operating contribution

| Item | Monthly amount |
|---|---:|
| Recurring revenue | **R80,998** |
| AI budget envelope (3× blended estimate) | (R12,288) |
| Shared infrastructure with 20% reserve | (R1,922) |
| Email/storage/other variable allowance | (R2,000) |
| Support/operations labour allowance (20 hours × R450) | (R9,000) |
| **Illustrative contribution before other overheads** | **R55,788** |

This is not net profit. It excludes customer acquisition, payment fees, sales commissions, onboarding labour beyond the stated support allowance, additional developers, security/legal/accounting/tax, insurance, financing costs, owner salary beyond the support allowance and any unmodelled provider overage. The R2,000 allowance is a placeholder, not a supplier quote. The 3× AI line is a planning reserve; actual measured cost may be lower or higher.

### Revenue scale scenarios with the same customer mix

| Customer count | Essential / Professional / Business | Monthly recurring revenue | Annualised recurring revenue |
|---:|---:|---:|---:|
| 5 | 1 / 3 / 1 | R40,499 | R485,988 |
| 10 | 2 / 6 / 2 | R80,998 | R971,976 |
| 25 | 5 / 15 / 5 | R202,495 | R2,429,940 |
| 50 | 10 / 30 / 10 | R404,990 | R4,859,880 |

Revenue scales with customer count; operating costs do too. Do not apply the ten-customer contribution number to 25 or 50 customers without adding the relevant infrastructure, support, customer success, integration and sales costs.

## B4. Pricing and margin rules

1. Do not sell unlimited AI or unlimited custom work.
2. Review actual provider cost per tenant monthly and adjust weighted usage units if model prices or prompt sizes change.
3. Keep AI cost within the product's pricing guardrail; price extra usage before the customer crosses the hard limit.
4. Charge onboarding separately and record onboarding hours so the fee covers real implementation work.
5. Quote integrations, data migration, policy writing, WhatsApp/SMS and bespoke workflows separately.
6. Treat support time as a cost even when Owen is initially providing it.
7. Review plan profitability, churn and customer-reported ROI after the first 2–3 paid pilots.

# Part D — Claude Code project harness

## D1. Subagent recommendation

Use **one lead/orchestrator agent plus four worker subagents running in parallel**. Do not spawn a large swarm for this first SaaS.

The four worker roles should be:

1. **SaaS architecture and security reviewer** — review tenancy, role permissions, threat model, data model and POPIA-related safeguards. Start read-only; do not let it independently rewrite core files.
2. **Backend and database engineer** — owns API routes, domain services, schema, migrations, RLS policies and tenant tests.
3. **AI/RAG engineer** — owns document parsing, chunking, embeddings, retrieval, Claude provider adapter, citations, model routing, usage metering and AI evals.
4. **Frontend engineer / UX implementer** — owns React pages, components, forms, chat UI, admin dashboards and responsive states.

The lead agent owns product alignment, task order, integration, shared types, merge decisions and release readiness. QA/security testing should be an explicit responsibility assigned across the reviewer and the lead; add a dedicated QA worker only after the codebase becomes large enough to justify a fifth worker.

### Parallel-work rules

- Maximum four workers in parallel for normal implementation tasks.
- Use parallel workers first for independent research, design reviews and separate folder ownership.
- Never let two workers edit the same files at the same time.
- Each worker must report changed files, assumptions, tests run, risks and open issues.
- The lead reviews every diff and runs the complete test suite after integration.
- No worker may run production migrations, change live secrets, delete customer data or deploy production without Owen's explicit approval.
- Do not allow unlimited nested subagents; keep orchestration shallow and predictable.

## D2. Skills to create

Claude Code now supports skills through `SKILL.md`. Custom slash commands have been merged into the skills system; a skill can be invoked as `/skill-name`. Existing `.claude/commands/` files still work, but build the new project workflows as skills.

Create these **nine core project skills** under `.claude/skills/<skill-name>/SKILL.md`:

1. `saas-product-planning` — turn a request into user stories, acceptance criteria, edge cases and scope boundaries; always check the PRD.
2. `multi-tenant-security` — tenant context, RLS, RBAC, data ownership, access-control tests and cross-tenant review checklist.
3. `hr-ai-safety-popia` — HR assistant boundaries, sensitive-data minimisation, safe escalation, privacy-by-design and POPIA review checklist. Must not claim legal compliance.
4. `ai-rag-engineering` — document ingestion, chunking, embedding, tenant-scoped retrieval, source citations, abstention, model routing and AI evaluation.
5. `api-development` — Express route/controller/service/repository conventions, validation, error handling, OpenAPI/API docs and idempotency.
6. `testing-and-quality` — unit, integration, E2E, accessibility, security and AI evaluation standards; do not mark a task complete without tests.
7. `incident-alerts-n8n` — durable outbox, sanitised incident payload, n8n workflow, retries, deduplication, email delivery and failure simulation.
8. `deployment-and-release` — local/staging/production separation, migrations, CI, smoke test, rollback and explicit production approval.
9. `cost-and-usage-control` — token metering, model costs, plan quotas, per-tenant usage reports, budget alerts and monthly margin review.

Every skill must include when to use it, step-by-step workflow, files to inspect, required tests, safety constraints and completion criteria. Keep `CLAUDE.md` concise; place long procedures in skills so they load on demand.

## D3. Slash commands to expose

Expose the following **eight user-invocable slash commands**. Use thin command-entry skills that reference the relevant core skill instead of duplicating long instructions. If the current Claude Code skill frontmatter supports a suitable command name, use it; otherwise create a concise command skill wrapper. Do not put long duplicate procedures in both places:

| Slash command | Behaviour |
|---|---|
| `/plan-feature` | Read PRD/spec, inspect repository, produce implementation plan and tests; no code edits until the plan is approved for high-risk changes. |
| `/implement-feature` | Implement one approved vertical slice with tests and documentation. |
| `/run-checks` | Run format, lint, type-check, unit, integration and relevant E2E/AI eval tests; report failures accurately. |
| `/security-audit` | Review changed code for tenant isolation, RBAC, secrets, injection, file upload and PII/HR data leaks. |
| `/review-diff` | Review current Git diff for correctness, regression, security and missing tests; do not edit unless asked. |
| `/deploy-staging` | Verify clean Git state, tests, migration plan, required env vars and deploy to staging only. |
| `/simulate-incident` | Trigger controlled test incidents for DB/provider/n8n/email failure and verify alert, retries and dead-letter behaviour. Never target production by default. |
| `/cost-report` | Summarise token usage and estimate per-company and platform-level monthly cost using current stored metering data. |

Each command must have clear inputs, output format and a stop condition. `/deploy-staging` must not deploy production. There should be no automatic `/deploy-production` command in the initial setup.

## D4. Hooks to configure

Create a small, reliable set of hooks in `.claude/settings.json` and scripts under `.claude/hooks/`.

1. **PreToolUse safety guard:** inspect Bash and file-write/edit tool calls. Block edits to `.env`, production secret files and generated credentials. Require human confirmation for destructive database commands, force pushes, production deployment commands and broad delete operations.
2. **PostToolUse formatting hook:** after relevant file edits, run the formatter on the changed file where practical. Do not run the full test suite after every keystroke.
3. **PostToolUseFailure hook:** record failed tool/command metadata to a local redacted development log. Never upload local source code or secrets to an external service.
4. **Stop/check hook:** before the agent reports completion, run appropriate lint/type/test checks for the changed areas and block completion if required checks fail. Provide a documented opt-out only for tasks where running the full suite is genuinely inappropriate.
5. **SubagentStop summary hook (optional):** require a structured summary of changed files, tests, risks and unresolved issues when a worker finishes.

Hooks are deterministic automation, not a replacement for code review. Do not put secrets in hook scripts. Make hook scripts compatible with Owen's Git Bash/Windows setup where possible, and document any shell dependencies.

## D5. MCP servers to configure

MCP servers are developer-tool integrations for Claude Code. They are separate from the production application integrations.

Start with these **three MCP servers**:

1. **Context7** — fetch up-to-date documentation for React, Vite, Express, Supabase, Postgres, Playwright and other selected libraries.
2. **GitHub MCP** — inspect repository issues, pull requests, branches and checks. Use read-oriented permissions first; no autonomous merge or release.
3. **Supabase MCP** — staging project only, initially read-only or with the narrowest available permissions. Never connect a broad production service-role credential to Claude.

Add a **fourth, optional Playwright MCP** for browser-based UI inspection and E2E assistance once the UI exists. Prefer normal Playwright test scripts in CI for repeatable tests.

### MCP safety rules

- Create a project-scoped `.mcp.json` with server definitions only when the official server endpoint/command has been verified.
- Use environment-variable placeholders for keys. Do not commit secrets.
- Do not invent server URLs or credentials. If a server needs an account token, document the setup step and pause for Owen to configure it.
- Review the permissions requested by every MCP tool before approving it.
- Never allow a development MCP to read or modify production employee data.
- `n8n` does not need to be an MCP server for this design. The SaaS backend calls an n8n webhook for internal incident alerts. Do not create an unnecessary n8n MCP integration.

## D6. Suggested Claude Code folder structure

```text
.claude/
├── agents/
│   ├── saas-security-reviewer.md
│   ├── backend-database-engineer.md
│   ├── ai-rag-engineer.md
│   └── frontend-engineer.md
├── skills/
│   ├── saas-product-planning/SKILL.md
│   ├── multi-tenant-security/SKILL.md
│   ├── hr-ai-safety-popia/SKILL.md
│   ├── ai-rag-engineering/SKILL.md
│   ├── api-development/SKILL.md
│   ├── testing-and-quality/SKILL.md
│   ├── incident-alerts-n8n/SKILL.md
│   ├── deployment-and-release/SKILL.md
│   ├── cost-and-usage-control/SKILL.md
│   ├── plan-feature/SKILL.md
│   ├── implement-feature/SKILL.md
│   ├── run-checks/SKILL.md
│   ├── security-audit/SKILL.md
│   ├── review-diff/SKILL.md
│   ├── deploy-staging/SKILL.md
│   ├── simulate-incident/SKILL.md
│   └── cost-report/SKILL.md
├── hooks/
│   ├── protect-sensitive-files.sh
│   ├── format-changed-file.sh
│   ├── log-tool-failure.sh
│   ├── validate-before-stop.sh
│   └── require-subagent-summary.sh
└── settings.json

.mcp.json
CLAUDE.md
```

Claude must confirm the current Claude Code configuration format before writing settings. Do not blindly paste deprecated configuration examples.

# Part E — Prompt to give Claude Code

Copy the prompt below into Claude Code from the root of the new project repository.

---

You are the lead software architect and engineering orchestrator for **OwenTech HR Intelligence**, a commercial multi-tenant SaaS product. Read these documents completely before writing application code:

- `OwenTech_HR_Assistant_PRD.md`
- `OwenTech_HR_Assistant_Technical_Spec.md`
- `OwenTech_HR_Assistant_Claude_Workflow_and_Cost_Model.md`

## Your first task is project setup and planning, not feature coding

1. Inspect the existing repository, Git state, installed runtime/toolchain and current Claude Code version. Do not overwrite or delete existing work.
2. Identify conflicts or missing decisions between the documents and the repository. Record assumptions rather than inventing credentials, customer data, URLs or provider configuration.
3. Produce `docs/implementation-roadmap.md`, `docs/architecture-decisions.md` and `docs/threat-model.md`.
4. Create the Claude Code project harness described in Part D: concise `CLAUDE.md`, nine reusable core skills, eight thin slash-command entrypoint skills, hooks, four specialised worker subagents and an `.mcp.json` template using safe placeholders.
5. Use one lead/orchestrator and no more than four worker subagents in parallel. Do not allow two workers to edit the same files. The lead owns integration and final review.
6. Verify current Claude Code documentation for skills, subagents, hooks, MCP and settings before generating configuration. Custom slash commands are implemented as skills unless there is a specific compatibility reason not to.
7. Configure Context7, GitHub and staging-only Supabase MCPs only after verifying their official setup instructions. Playwright MCP is optional. Do not configure an n8n MCP; production alerts use a normal signed webhook.
8. Create `.env.example` with placeholders only. Ensure `.env`, local secrets, API keys, Supabase service-role keys and provider credentials are ignored by Git.
9. Do not use production credentials or production customer data. Do not run destructive migrations, reset commands, production deployments or customer-data deletion.
10. Present the recommended repository structure, architecture, implementation milestones, exact test strategy, risks, and list of decisions that require Owen's approval.

## Engineering priorities

- Tenant isolation is the first security gate. No feature work should bypass tenant context, RLS, role checks or isolation tests.
- Build the AI HR operations foundation described in the PRD: document-grounded HR assistant, source citations, safe abstention, structured HR request handling, plan entitlements and weighted usage metering. Do not build a general-purpose chatbot that invents company policy.
- Treat HR data as sensitive. Do not collect or ingest employee medical files, ID documents, bank details, disciplinary records or biometric information in the MVP.
- The assistant must not make hiring, firing, disciplinary, performance, compensation or employee-entitlement decisions.
- AI calls must be metered per tenant in weighted standard units, rate-limited and bounded by plan allowance; long-context and stronger-model calls can consume more than one unit.
- n8n is for OwenTech internal incident notification only. Store incidents and notification work in a durable outbox before sending a webhook. Email alerts must be sanitised and retryable.
- Use four worker subagents in parallel at most: security reviewer, backend/database engineer, AI/RAG engineer and frontend engineer. The main agent is the lead. No overlapping file ownership.
- Test each milestone before proceeding. Report test commands and real outcomes; never claim a test passed unless it was run and passed.
- Owen is learning the stack. Explain significant architecture decisions in plain language and give terminal commands in Git Bash format when terminal instructions are needed.

## Stop condition

Do not begin implementing product features until you have completed the repository reconnaissance, initial architecture/security review, Claude Code harness, MCP placeholder configuration and implementation roadmap, then presented the plan for Owen's review.

---

# Part F — How to manage the product financially

At the end of every month, calculate these values from real telemetry:

1. Revenue per company and plan.
2. AI input/output token spend by company and model.
3. Embedding spend and document-ingestion volume.
4. Hosting/database/email/n8n shared cost.
5. Support and onboarding hours per company.
6. Customer's gross contribution: monthly fee minus its estimated variable AI/email/storage cost and allocated support cost.
7. Total platform contribution: all recurring revenue minus infrastructure, model usage, service fees and measured support labour.

Review plan allowances whenever a company's average usage approaches 80% of its package or the AI cost per company rises above the pricing assumptions. Never wait for an unexpectedly large provider invoice to discover that usage is unbounded.

# Part G — Sources checked for this planning draft

Supplier pricing and public competitor pricing were checked on 11 December 2026. Re-check before implementation, purchasing and customer contracts; prices, exchange rates and terms can change.

### Infrastructure and AI providers

- Anthropic Claude API pricing: https://platform.claude.com/docs/en/about-claude/pricing
- Claude Haiku 5.5 model pricing: https://platform.claude.com/docs/en/models/haiku-5-5/overview
- Anthropic embeddings guidance: https://platform.claude.com/docs/en/build-with-claude/embeddings
- Voyage AI pricing: https://docs.voyageai.com/docs/pricing
- Supabase pricing and project/compute allowances: https://supabase.com/pricing
- Supabase compute pricing: https://supabase.com/docs/guides/platform/compute-and-disk
- Render pricing: https://render.com/pricing
- n8n pricing: https://n8n.io/pricing/
- n8n licence/use-case FAQ: https://support.n8n.io/article/can-i-use-your-license-for-my-use-case
- Resend pricing: https://resend.com/pricing

### South African HR software price references

These are public list-price references, not a like-for-like feature comparison or proof of customer willingness to pay:

- GamHR pricing: https://gamhr.co.za/pricing
- LetterUp pricing: https://letterup.co.za/pricing
- Echoo pricing: https://echoo.co.za/pricing/

### Claude Code and privacy/security references

- Claude Code skills: https://code.claude.com/docs/en/skills
- Claude Code subagents: https://code.claude.com/docs/en/sub-agents
- Claude Code hooks: https://code.claude.com/docs/en/hooks
- Claude Code MCP: https://code.claude.com/docs/en/mcp
- South African POPIA Act: https://www.gov.za/documents/protection-personal-information-act
- POPIA sections 19–22 security safeguards, operators and security compromises: https://www.justice.gov.za/legislation/acts/2013-004.pdf

The cost estimates use USD/ZAR 17.4699 and EUR/ZAR 18.9276 as checked on 11 December 2026. They are planning conversions, not locked rates. n8n's €20 Starter price is billed annually, so the approximate annual prepayment is €240 (about R4,543 at this FX rate), even though the table expresses it as a monthly equivalent.
