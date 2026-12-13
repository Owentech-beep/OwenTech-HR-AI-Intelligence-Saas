# M6 plan — HR requests and notifications

Status: **approved by Owen (2026-12-13), all five recommendations accepted.** Built on `feat/m6-hr-requests`.

**Changes during implementation:**

- **A fourth email template**, `request_assigned`, tells an HR person when a request is assigned to them. It
  isn't sent when someone assigns a request to themselves.
- **HR can reopen a resolved request** (resolved → in progress), as well as the employee within 14 days.
- **Email settings** use the variables `.env.example` already reserved: `EMAIL_PROVIDER_API_KEY` (the Resend key)
  and `EMAIL_FROM`.
- **The email switch** sits on the HR request queue and only company admins see it. There's no company settings
  page yet.

Source: `docs/implementation-roadmap.md` M6; Technical Spec §5 (`hr_requests`), §6 (role table), §7 (HR request
API), §11 (notifications must not reveal other employees' data); PRD §5.4; threat model (employee data).

## 1. Request in one sentence

Employees raise HR requests, from the assistant's abstention card or from a Requests page, and follow their
progress. HR managers and company admins triage, assign, comment on and resolve them. Email tells people about
the key steps without containing any request text.

## 2. Scope

**In scope:**

- `hr_requests` and `hr_request_comments`;
- creating a request from chat (the abstention card) or the portal;
- triage, assignment, priority, category, due date and status changes;
- filters, a list view and a board view (Fernly Kanban);
- email notifications through the job queue and a Resend adapter;
- a per-company switch for those emails;
- turning on the "Create HR request" button.

**Out of scope:**

- AI categorisation or summarising of requests (there is no AI in M6);
- internal HR-only notes, assignment rules and SLA targets (Phase 2, PRD §7);
- line-manager team access (Phase 2);
- dashboards (M7);
- browser E2E tests with Playwright (M9).

## 3. Decisions (Owen, 2026-12-13)

1. **Email:** build it now. Until a Resend account and sending domain exist, email jobs finish as `cancelled`
   with `email_not_configured`, and everything in the app works. The account and domain are added near launch.
2. **Visibility:** company admins and HR managers see all of the company's requests. Line managers and
   employees see only their own.
3. **Exit test:** an API journey test now; the browser E2E test comes in M9.
4. **Reopening:** an employee can reopen a resolved request by replying within 14 days.
5. **Migration and policy:** migration `0015_hr_requests.sql` and policy `0005_m6_hr_requests_grants_and_rls.sql`
   are approved for the dev database.

## 4. Rules

- **Privacy:**
  - HR sees only what the employee wrote in the request, never the chat.
  - `conversation_id` and `source_message_id` let the employee jump back to the chat. They grant HR nothing.
- **Status changes:**

  | From                       | To                                | Who                                       |
  | -------------------------- | --------------------------------- | ----------------------------------------- |
  | open                       | triaged, in_progress              | HR                                        |
  | triaged                    | in_progress, waiting_for_employee | HR                                        |
  | in_progress                | waiting_for_employee              | HR                                        |
  | waiting_for_employee       | in_progress                       | HR, or automatically on an employee reply |
  | open … in_progress         | resolved                          | HR                                        |
  | resolved                   | closed                            | HR                                        |
  | resolved (≤ 14 days)       | in_progress                       | automatically on an employee reply        |
  | any status before resolved | closed (withdrawn)                | the requester                             |
  | closed                     | nothing                           | nobody                                    |
  - `resolved_at` is set on resolve and cleared on reopen. `closed_at` is set on close.
  - `first_response_at` is set by the first HR comment or the first status change made by someone other than
    the requester.

- **Assignee:** an active `company_admin` or `hr_manager` of the same company, enforced by a database trigger.
- **Numbers:** `number` is per company (#1, #2…), assigned by a trigger and unique per company.
- **Sensitive data:**
  - The form warns against ID numbers, bank details and medical details.
  - The server rejects South African ID numbers in the subject, description and comments (the M3 detector).
- **One request per abstention:** `source_message_id` is unique. A second create returns the existing request
  (`200` with `existing: true`).

## 5. Data model

Migration `0015_hr_requests.sql` and policy `0005`, following the M2 pattern: `company_id` on every row,
composite foreign keys on `(company_id, id)`, and RLS forced.

- **`hr_requests`:**
  - fields: `id`, `company_id`, `number`, `requester_user_id`, `assigned_to_user_id`, `conversation_id`,
    `source_message_id`, `subject` (3–150 characters), `description` (≤ 4,000 characters), `category`,
    `priority`, `status`, `source` (`assistant` | `employee_portal` | `admin`), `due_at`, `first_response_at`,
    `resolved_at`, `closed_at`, `created_at` and `updated_at`;
  - categories: `leave`, `pay_and_benefits`, `working_hours`, `policies`, `documents_and_letters`,
    `onboarding`, `workplace_concern`, `other`.
- **`hr_request_comments`:**
  - fields: `id`, `company_id`, `request_id`, `author_user_id`, `body` (1–4,000 characters), `created_at`;
  - append-only.
- **`companies.hr_request_emails`:** boolean, default true. Company admins change it with `PATCH /company`.
- **RLS:**
  - **Requests:** a row is visible when it is in the same company AND (it is the caller's own request OR the
    caller is an active admin or HR manager).
  - **Insert:** the requester must be the current user.
  - **Update:** allowed only for rows the caller can see. Which columns each role may change is checked by the
    API and by a guard trigger.
  - **Comments:** follow the request's visibility.
- **Functions:** `app.member_emails(uuid[])` is a SECURITY DEFINER function for `app_worker`. It returns the
  emails of active members of the current company only.

## 6. API

`requests.create` is granted to every role. `requests.manage` is granted to company admins and HR managers.

| Endpoint                         | Who                                                      |
| -------------------------------- | -------------------------------------------------------- |
| `POST /hr-requests`              | everyone                                                 |
| `GET /hr-requests`               | own requests, or all of them for HR (filters, 25 a page) |
| `GET /hr-requests/assignees`     | HR                                                       |
| `GET /hr-requests/:id`           | the requester or HR; anyone else gets 404                |
| `PATCH /hr-requests/:id`         | HR (all fields); the requester can only withdraw         |
| `POST /hr-requests/:id/comments` | the requester or HR                                      |

**Rate limits:** 10 creates per user per hour, and 60 comments per user per hour.

**Audit:** `hr_request.created`, `hr_request.updated` (changed fields with old and new values, no text) and
`hr_request.commented` (no text).

## 7. Email

- **Queueing:** `notify.email` jobs are written in the same transaction as the change. The payload holds the
  template, the request id and number, the category, the status and the recipients' user ids. It contains no
  text and no email addresses.
- **Sending:** the worker looks up the addresses with `app.member_emails`. It sends one email per recipient
  through Resend, with an `Idempotency-Key`, and retries with backoff.
- **Templates:**

  | Template          | Recipients                                                                 |
  | ----------------- | -------------------------------------------------------------------------- |
  | `request_created` | active admins and HR managers, minus the requester                         |
  | `request_status`  | the requester                                                              |
  | `request_comment` | the other party (the requester, or the assignee or all HR when unassigned) |

- **Without email set up:** when `RESEND_API_KEY` or `EMAIL_FROM` is missing, jobs finish
  `cancelled / email_not_configured`. When a company has turned emails off, no job is created.

## 8. UI

- **`/requests`:**
  - employees see "My requests" and "New request";
  - HR sees a queue with filters and List | Board tabs;
  - on the board, cards move through a status menu (works with a keyboard), and on phones it becomes a stacked
    list.
- **`/requests/:id`:** a header (number, status, category, priority, assignee), the thread and a reply box,
  with an HR side panel for status, assignee, priority, category and due date.
- **`/requests/new?from=<messageId>`:** pre-filled from the abstention card.
- **Company settings:** the email switch (company admins only).

## 9. Tests

- **Unit:** the transition table, the ID-number check and the email wording (no request text).
- **API:**
  - access control and 404s;
  - each transition, allowed and refused;
  - assignee checks;
  - one request per abstention;
  - emails queued once per event, with the company switch respected;
  - rate limits;
  - the journey: unsupported question → request → HR resolves → employee sees it resolved and an email job is
    queued.
- **Integration (dev database):**
  - RLS for both tables (other company, and a colleague in the same company);
  - composite foreign keys;
  - the assignee trigger, numbering and the guard trigger;
  - `app.member_emails` scoped to the current company.
- **Worker:**
  - `notify.email` with a fake sender: sent, retry and dead-letter paths;
  - the "not configured" case.
- **Web:**
  - the list, the board and the filters;
  - the detail page and the reply box;
  - the pre-fill from chat;
  - HTML shown as plain text.
