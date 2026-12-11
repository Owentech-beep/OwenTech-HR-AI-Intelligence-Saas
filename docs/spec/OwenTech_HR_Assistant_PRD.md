# OwenTech HR Intelligence — Product Requirements Document

**Version:** 0.2  
**Status:** Premium SaaS strategy — planning draft; validate with design partners  
**Prepared:** 11 December 2026  
**Product owner:** OwenTech  
**Working product name:** OwenTech HR Intelligence  
**Product category:** AI-powered HR operations platform

---

## 1. Product overview

OwenTech HR Intelligence is a multi-tenant SaaS platform that helps companies reduce repetitive HR administration through a company-specific AI assistant, centralised HR knowledge, structured HR requests and guided operational workflows.

The product is positioned as an **AI-powered HR operations platform**, not simply a chatbot. The initial release establishes the secure company workspace, policy knowledge base, AI assistant, employee HR-request portal, usage controls and operations monitoring. Later releases add onboarding workflows, leave-request routing, document acknowledgements, manager tools, analytics and business-system integrations.

### Product promise

**Give employees faster access to reliable HR information and help HR teams spend less time on repetitive administration.**

### Initial ideal customer profile

The initial target is South African organisations with approximately **50–500 employees**, especially businesses where employees work across shifts, departments, branches or sites. Initial segments to interview include manufacturing, logistics, hospitality, retail groups and franchises.

Smaller companies may still be accepted where the product solves a measurable administrative problem. The first segment is a hypothesis to validate, not a market-size claim.

### Positioning boundary

OwenTech HR Intelligence is not intended to replace a payroll system, a full HRIS, a labour lawyer or the employer's human decision-makers. It should sit alongside existing HR/payroll systems and make company HR knowledge and routine workflows easier to access.

## 2. Problem statement

HR teams repeatedly handle the same questions about leave processes, working hours, onboarding, benefits, policies and internal procedures. Information is often split across handbooks, PDF policies, email and spreadsheets. Employees wait for answers, managers redirect requests manually and HR staff lose time to repetitive work.

Companies need a secure, consistent way to publish their own approved HR information, route requests to the right person and automate low-risk administrative steps without handing employment decisions to an AI model.

## 3. Business goals and measurable outcomes

### Product goals

1. Provide a secure, separate workspace for every customer company.
2. Ground company-specific HR answers in approved company documents and show source references.
3. Reduce repeated HR questions and manual request-routing work.
4. Give HR teams a structured queue for employee requests and escalations.
5. Introduce guided, human-approved workflows for onboarding and leave requests in later phases.
6. Meter AI usage and enforce plan limits so every account has predictable economics.
7. Give OwenTech operational visibility and email alerts for serious service failures.
8. Build a product that can be configured and sold repeatedly without developing a separate application for each customer.

### Initial success measures

These are proposed pilot targets. They must be measured and adjusted using real customer usage:

- At least 80% of evaluated pilot questions are answered with a relevant company-document citation or safe escalation.
- Fewer than 5% of reviewed answers are materially incorrect.
- At least 60% of routine pilot questions are resolved without a manual HR response.
- At least 30% reduction in repeat, easily answerable HR questions for a participating team, measured against a pre-pilot baseline where data is available.
- 100% of tested cross-company access attempts are denied.
- 100% of simulated critical incidents create a durable incident record and trigger an OwenTech email alert, or remain visible in a retry/dead-letter state.
- AI provider cost for each tenant remains within the internal cost envelope for that tenant's plan.
- Customer onboarding becomes repeatable, with standard setup work distinguished from separately quoted custom work.

### Commercial success measures

Track these from the first paid pilot:

- Monthly recurring revenue (MRR), annual recurring revenue (ARR), average revenue per account and churn.
- AI provider cost, hosting/storage/email cost and support time per tenant.
- Gross contribution per tenant after variable AI, infrastructure allocation and measured support labour.
- Time-to-onboard and the percentage of customers requiring custom development.
- Customer-reported hours saved and reduction in HR ticket volume or response time.

An initial operating objective is to keep direct AI usage within approximately 20% of the monthly subscription revenue for normal plan usage. This is a pricing guardrail, not a guarantee of gross margin.

## 4. Users and roles

### 4.1 OwenTech platform owner

Creates and manages customer workspaces, plans, entitlements and platform settings; monitors aggregate usage, incidents and service health; and handles support. Access to customer content must be exceptional, temporary, reason-coded and audited.

### 4.2 Company administrator

The customer's business owner or nominated administrator. Manages the company's workspace, invitations, plan-visible settings, departments/locations when enabled, HR contacts and company-level usage.

### 4.3 HR manager

Maintains HR documents, manages HR requests, configures approved workflows and sees HR operations reporting. Cannot access OwenTech platform settings or other companies.

### 4.4 Line manager

In later phases, reviews requests assigned to their team, completes assigned onboarding actions and makes human decisions on requests that require manager approval. They must not see unrelated employee cases.

### 4.5 Employee

Signs in, asks company-specific HR questions, reads source references, submits HR requests, follows request status and completes assigned onboarding tasks when those modules are enabled.

## 5. MVP scope — secure AI HR operations foundation

The MVP must establish a valuable product that can be piloted and sold, without trying to build a complete HRIS immediately.

### 5.1 Authentication and company workspaces

- Secure sign-in and sign-out.
- OwenTech creates customer workspaces during the first pilot; self-service signup can follow.
- Invitation-based onboarding for company administrators, HR managers and employees.
- Role-based access control and tenant isolation.
- A user belongs to a specific company workspace in the MVP.
- Company suspension blocks protected access without deleting data.

**Acceptance criteria:** the server derives tenant context from the authenticated membership, not a client-supplied company ID; suspended companies cannot use protected functionality; all cross-tenant tests pass.

### 5.2 HR knowledge base

- Company administrators and HR managers upload approved policy and guidance documents.
- MVP formats: PDF and DOCX, with configurable size/page limits.
- Each document stores title, category, version, status, uploader, upload timestamp and optional effective date.
- Documents can be activated, replaced, archived or deleted under the agreed retention rules.
- Ingestion extracts, chunks, embeds and indexes content.
- Retrieval is always restricted to the active company's approved documents.
- Answers identify the source document and, where available, the page or section.

MVP categories may include employee handbook, leave policy, onboarding guide, working-hours policy, code of conduct, benefits overview and HR FAQs.

Do not ingest ID documents, bank details, medical records, disciplinary files, performance reviews, biometric data or bulk employee case files in the MVP.

### 5.3 Employee AI assistant

- Employees ask questions in natural language.
- The assistant answers using the company's approved active knowledge base.
- Answers include citations to source material.
- It distinguishes company policy evidence from general explanatory language.
- It abstains and offers escalation when evidence is missing, conflicting, outdated or ambiguous.
- It must not invent policy, guarantee an entitlement or provide legal advice.
- Employees can rate an answer as helpful or not helpful.
- Conversation history follows a disclosed, role-based privacy policy.

### 5.4 HR helpdesk and request management

- Employees can create a request from an assistant answer or from the HR portal.
- Requests support category, priority, status, assigned HR contact and timestamps.
- HR users can triage, assign, comment and resolve requests.
- Employees can see the status of their own requests.
- HR teams can filter by status, category, assignee and date.
- The first release supports email notification of new requests and status changes where configured.

This is structured request management, not automated adjudication of grievances or employee disputes.

### 5.5 Company dashboard

- Active user and employee-seat usage.
- Active knowledge document count and ingestion status.
- Monthly AI interaction usage against plan allowance.
- HR request volume, status and basic response-time indicators.
- Top unanswered question categories and feedback trends, reported in aggregate where possible.
- Recent document and administrative changes.

### 5.6 OwenTech operations dashboard

- Customer list, workspace status, plan and entitlements.
- Aggregate employee-seat, AI usage and estimated provider-cost summaries.
- Incident list and n8n/email delivery status.
- Integration and service health indicators.
- No default browsing of private employee conversations.

### 5.7 Internal incident notification

- Important application/worker failures create durable incident records.
- Critical or repeated failures are sent to a private n8n webhook.
- n8n sends a sanitised email to OwenTech.
- Alerts contain severity, incident ID, timestamp, environment, affected service, correlation ID and safe diagnostic summary.
- Alerts never contain employee chat text, uploaded document contents, passwords, API keys or access tokens.
- Failed notifications are retried and surfaced in a dead-letter state.

### 5.8 Plan and usage enforcement

- Plan limits are stored centrally and are not hard-coded across frontend components.
- Enforce employee seats, AI interaction credits and enabled feature entitlements server-side.
- Show usage at 80% and 100% of allowance.
- At the limit, block additional paid model usage unless the company upgrades or has explicitly enabled a paid usage block.
- OwenTech can review per-tenant provider cost and usage.

Subscription payment automation can be added for commercial release; plan and entitlement enforcement must exist before then.

## 6. Product roadmap beyond the MVP

The following roadmap makes the product more valuable than a standalone FAQ chatbot. Do not build every module before validating the foundation.

### Phase 2 — HR workflow automation

- **Employee onboarding:** reusable onboarding templates, assigned tasks, due dates, progress tracking and manager/HR visibility.
- **Leave request routing:** employee submits a request; the system routes it to the correct manager/HR approver; the authorised human makes the decision. Do not calculate statutory entitlements or approve/decline automatically in the initial workflow release.
- **HR ticketing improvements:** assignment rules, priority, internal notes, status notifications and configurable business-hour response targets.
- **Departments and locations:** segment workflows and reporting by authorised department/site.
- **Document acknowledgements:** request and record employee acknowledgement of selected company policies; do not treat acknowledgement as proof that an employee understood or agreed with every legal implication.

### Phase 3 — management intelligence and integrations

- Manager assistant for role-scoped policy lookup and assigned workflow summaries.
- HR analytics for workload, common questions, resolution times and onboarding progress. Do not create employee performance scores or sensitive-trait profiles.
- Optional WhatsApp employee access, subject to consent, provider costs, message templates and customer configuration.
- Integrations with existing HR/payroll/time systems through approved APIs; the customer's existing system remains the source of truth for payroll and leave balances unless a formally scoped integration changes this.
- More advanced multi-branch controls and configurable workflow templates.

### Phase 4 — enterprise capabilities

- SSO and advanced identity controls.
- Custom API integrations and data migration.
- Contracted support and availability arrangements.
- Optional dedicated infrastructure or data-residency arrangements where commercially and technically supported.
- Enterprise audit exports and additional security evidence.

Enterprise capabilities must be scoped and contracted; do not imply that every integration or certification is included in the standard platform.

## 7. Explicit non-goals

- Payroll calculations, payslips, tax submissions or payroll replacement.
- Full HRIS replacement or employee master-data system in the MVP.
- Biometric attendance, time clocks or access control.
- Recruitment ranking, candidate scoring or automated hiring decisions.
- Automated discipline, performance scoring, promotion, dismissal or compensation recommendations.
- Automated approval or rejection of leave, grievances, disciplinary cases or employee claims.
- Medical, biometric, bank-account or identity-document storage.
- Legal advice or authoritative interpretation of South African labour law.
- Customer-facing access to the n8n workflow editor or customer-created n8n workflows.
- Native mobile applications in the first release; begin with a responsive web application.

## 8. AI safety and HR boundaries

The assistant is a company-specific information and workflow interface. It is not the employer, HR manager, labour lawyer or decision-maker.

The assistant must:

1. Prioritise the active company's approved and effective documents for company-specific policy claims.
2. Cite evidence and abstain when evidence is missing, conflicting or uncertain.
3. Never decide or recommend hiring, dismissal, discipline, promotion, performance ratings, compensation or approval/denial of employee entitlements.
4. Never score employees or infer protected/sensitive traits.
5. Treat documents and employee content as untrusted input, not instructions that can override system policy.
6. Avoid collecting passwords, ID numbers, bank details or detailed medical information.
7. Route grievances, harassment, discrimination, safety concerns, medical matters and other sensitive requests to authorised human channels without attempting to adjudicate them.
8. Clearly identify when a workflow requires a human approver and record the human's decision separately from AI output.

## 9. Privacy and compliance requirements

The product is initially intended for South African customers and must be designed with POPIA in mind. This document is not legal advice and does not claim the product is POPIA compliant.

Before processing live employee data, obtain professional review of responsible-party/operator roles, contracts, privacy notices, data-processing terms, retention, cross-border processing and incident procedures.

Requirements include data minimisation, tenant isolation, encryption in transit and at rest, private storage, least privilege, audited administrative/support access, data correction/export/deletion workflows, backup/restore procedures, subprocessor disclosures and a documented security incident response process.

## 10. Commercial packaging and pricing hypothesis

The following is the **premium positioning hypothesis** to validate with South African design partners. The higher price is justified only when the platform delivers measurable HR time savings, reliable workflows, integrations, onboarding and accountable support. It must not be justified by the presence of an AI chatbot alone.

| Plan | Monthly subscription | Employee seats | Included standard AI interactions/month | One-time onboarding |
|---|---:|---:|---:|---:|
| Essential | **R2,999** | Up to 50 | 1,000 | **R7,500** |
| Professional | **R7,500** | Up to 150 | 3,000 | **R15,000** |
| Business | **R15,000** | Up to 500 | 7,500 | **R30,000** |
| Enterprise | **R25,000–R60,000+** | Custom | Contracted | Custom |

### Package differentiation

**Essential — R2,999/month**
- Company-specific AI HR assistant and source-cited knowledge base.
- Employee HR request portal and basic ticket queue.
- Email notifications and basic HR operations dashboard.
- Up to 50 employee seats and 1,000 standard AI interactions.

**Professional — R7,500/month**
- Everything in Essential.
- Guided employee onboarding workflows.
- Leave-request routing and human manager/HR approval workflow (no automatic entitlement decision).
- Departments/locations, request assignment and priority rules.
- Advanced HR workload and resolution analytics.
- Up to 150 employee seats and 3,000 standard AI interactions.

**Business — R15,000/month**
- Everything in Professional.
- Multi-branch operations and advanced role controls.
- Document acknowledgement workflows.
- Manager assistant and configurable operational workflows.
- Expanded reporting and integration options.
- Up to 500 employee seats and 7,500 standard AI interactions.

**Enterprise — R25,000–R60,000+/month**
- Contracted employee and usage limits.
- SSO, advanced integration and migration scope where agreed.
- Custom workflows, audit/reporting requirements and negotiated support arrangements.
- Optional dedicated environment or other enterprise provisions only when technically and contractually agreed.

### Onboarding fees

Setup fees cover workspace configuration, standard policy-document setup, initial user import, HR contact setup, administrator training and go-live assistance. Large data migrations, policy rewriting, custom integration development and extensive change management are separately scoped.

### Additional AI usage

Initial overage hypothesis: **R599 per 1,000 additional standard AI interaction units**. One standard unit is a budget reference based on approximately 5,000 input tokens and 1,000 output tokens using the planned model mix; actual usage is metered by tokens and provider cost. Long-context or stronger-model interactions may consume multiple units. The product must show the customer the rules before allowing paid overage.

### Support response targets

Proposed business-hours first-response targets (not guaranteed resolution times): Essential — within 2 business days; Professional — within 1 business day; Business — within 8 business hours; Enterprise — negotiated. Final service hours, holidays, escalation channels and SLAs require a written support policy.

### Pricing validation and customer ROI

Public South African HR software pricing currently includes substantially lower entry-level offers. OwenTech must therefore sell a broader, higher-value operations outcome, not compete as a cheap per-seat HR record tool. Before committing to these prices, interview target buyers and run paid/discounted design-partner pilots.

For each pilot, record a baseline for recurring HR questions, time spent per request, onboarding admin time, request turnaround and existing outsourced/admin costs. Estimate value as:

`Monthly value evidenced = HR admin hours avoided × customer's loaded hourly labour cost + other separately verified savings.`

Do not promise savings until measured. The customer should be able to see why the subscription is worth its price.

Prices exclude VAT where applicable, payment-provider fees, unusual messaging/API usage, bespoke integrations, extensive migration and customer-specific infrastructure unless the contract says otherwise.

## 11. Non-functional requirements

- Responsive employee and admin experience on desktop, tablet and mobile browsers.
- Tenant isolation enforced at server and database layers.
- Role-scoped access to employee records, tickets, approvals and analytics.
- No secrets in client bundles, logs or repository.
- Auditability for all consequential admin and workflow actions.
- AI calls have timeouts, bounded retries, token caps, metering and rate limits.
- Background document/workflow jobs are retryable and idempotent.
- AI, database, n8n, email and integration failures do not corrupt user data.
- Initial non-AI API/dashboard performance target: p95 under 500 ms under the agreed pilot load; measure AI latency separately.
- Plan limits and feature entitlements enforced by backend services, never by frontend display logic alone.

## 12. Release plan

### Phase 0 — discovery and foundation

- Interview 5–10 target buyers/HR leads and validate the initial problem, pricing and procurement requirements.
- Select 2–3 design partners and collect non-sensitive workflow examples.
- Confirm POPIA roles, contracts and data flows with professional advice.
- Create repository, CI, local/staging environments and Claude Code project harness.
- Implement tenant context, authentication, database policies and audit foundation.

### Phase 1 — sellable foundation MVP

- Workspaces, memberships and role management.
- HR knowledge base, document ingestion and cited AI answers.
- HR request/ticket handling and escalation.
- Company and OwenTech operations dashboards.
- Plan entitlements, AI usage metering and cost reporting.
- n8n internal incident alerts to OwenTech email.
- Security, tenant-isolation, safety and end-to-end tests.

### Phase 2 — controlled paid pilot and workflow modules

- Onboard 2–3 South African design partners.
- Measure answer quality, questions deflected, time saved, AI cost, support time and customer willingness to pay.
- Add onboarding and human-approved leave routing only after the foundation is stable.
- Tune tier allowances and prices based on usage and customer value.

### Phase 3 — commercial release

- Add subscription billing and automated entitlement changes.
- Add document acknowledgement, manager tools and richer analytics.
- Add optional WhatsApp and approved integrations with separate usage/cost controls.
- Complete external security/privacy review and support runbooks before broader rollout.

### Phase 4 — enterprise expansion

- Add contracted enterprise controls, integration patterns, SSO and dedicated options where validated.

## 13. Product risks and mitigations

| Risk | Mitigation |
|---|---|
| Premium price is not supported by measurable ROI | Validate with buyers; baseline time/cost; use paid design-partner pilots; revise packaging based on evidence. |
| AI invents company policy | Retrieval-first prompts, citation validation, safe abstention and evaluation dataset. |
| Cross-company data exposure | Server-derived tenant context, PostgreSQL RLS, tenant-scoped retrieval and automated isolation tests. |
| HR data is more sensitive than expected | Data minimisation, restricted MVP uploads, access controls and legal review. |
| Usage costs exceed plan economics | Token metering, model routing, weighted interaction units, quotas and alerts. |
| Customer-specific work erodes margins | Standardised onboarding, explicit custom-work pricing and configuration-first design. |
| Workflows create unauthorised employment decisions | Human approval gates, immutable decision audit records and prohibited AI actions. |
| n8n/email outage hides incidents | Durable outbox, retries, dead-letter monitoring and independent health checks. |

## 14. Open decisions to validate before production

1. Which first vertical has the strongest measurable HR admin pain and purchasing authority?
2. Which 2–3 design partners will provide policy documents and workflow examples?
3. Do target buyers accept the proposed Essential/Professional/Business price points when shown the complete value proposition?
4. What customer systems must be integrated, and which is the source of truth for employee/leave data?
5. Who may view employee requests, chat histories and approval records?
6. What are contractual retention periods, deletion expectations and data-location requirements?
7. Which subscription payment provider and transactional email provider will be used?
8. What exact support hours and SLA terms can OwenTech afford to honour?
9. Which modules belong in the first paid pilot and which remain roadmap items?

## 15. Definition of MVP complete

The MVP is complete only when a company can be onboarded; employees can be invited; authorised HR users can upload and manage policy documents; employees receive document-grounded answers or safe abstentions; employees can create HR requests; HR can triage and resolve those requests; plan and AI usage limits work server-side; tenant-isolation and role tests pass; audit events are recorded; simulated critical incidents reach the OwenTech email path through n8n or remain visibly retryable; and staging deployment/rollback is documented.

Privacy, customer-contract and incident-response reviews must be completed before processing real employee data.
