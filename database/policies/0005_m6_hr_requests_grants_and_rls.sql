-- M6 grants and Row Level Security for HR requests (M6 plan §5, Technical Spec §6 role table, ADR-004).
--
-- Same rules as 0001–0004: RLS enabled and FORCED; policies key on app.current_company_id() and
-- app.current_user_id(), which are NULL when unset, so nothing matches (fail closed). Supabase's PostgREST
-- roles get nothing.
--
-- Visibility (decided by Owen, 2026-12-13): company admins and HR managers see every request of their company;
-- everyone else (line managers, employees) sees only the requests they raised. Comments follow the request.
--
-- app_api may:  create requests as the current user (linked chat message/conversation must be the caller's
--               own); update requests it can see (the guard trigger in 0015 limits requesters to withdraw /
--               reopen and checks the status machine and assignee); append comments to visible requests.
-- app_api may NOT: delete requests or comments; edit or delete comments; change immutable columns.
-- app_worker:   only app.member_emails() (recipient addresses for notify.email jobs).
-- Safe to re-run: revoke/grant are idempotent; policies are dropped and recreated (no data is touched).

revoke all on table public.hr_requests, public.hr_request_comments
from public, anon, authenticated, service_role;

alter table public.hr_requests          enable row level security;
alter table public.hr_requests          force row level security;
alter table public.hr_request_comments  enable row level security;
alter table public.hr_request_comments  force row level security;

grant execute on function app.current_user_manages_requests() to app_api;
grant execute on function app.hr_requests_before_insert() to app_api;
grant execute on function app.hr_requests_guard() to app_api;
grant execute on function app.hr_request_comments_guard() to app_api;
grant execute on function app.member_emails(uuid[]) to app_worker;

-- The per-company email switch (PATCH /company, company admins only — checked by the API).
grant update (hr_request_emails) on public.companies to app_api;

-- ── hr_requests ──────────────────────────────────────────────────────────────

grant select on public.hr_requests to app_api;
grant insert (
  id, company_id, requester_user_id, conversation_id, source_message_id, subject, description, category,
  priority, source
) on public.hr_requests to app_api;
grant update (assigned_to_user_id, subject, description, category, priority, status, due_at, first_response_at)
  on public.hr_requests to app_api;

drop policy if exists hr_requests_select on public.hr_requests;
create policy hr_requests_select on public.hr_requests
  for select to app_api
  using (
    company_id = app.current_company_id()
    and (requester_user_id = app.current_user_id() or app.current_user_manages_requests())
  );

drop policy if exists hr_requests_insert on public.hr_requests;
create policy hr_requests_insert on public.hr_requests
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and requester_user_id = app.current_user_id()
    -- Linked chat items must be the caller's own (the subqueries run under messages/conversations RLS,
    -- which only shows the current user's own conversations).
    and (source_message_id is null or exists (
      select 1 from public.messages m
      where m.company_id = hr_requests.company_id and m.id = hr_requests.source_message_id
        and m.role = 'assistant' and m.outcome = 'abstained'
    ))
    and (conversation_id is null or exists (
      select 1 from public.conversations c
      where c.company_id = hr_requests.company_id and c.id = hr_requests.conversation_id
    ))
  );

drop policy if exists hr_requests_update on public.hr_requests;
create policy hr_requests_update on public.hr_requests
  for update to app_api
  using (
    company_id = app.current_company_id()
    and (requester_user_id = app.current_user_id() or app.current_user_manages_requests())
  )
  with check (
    company_id = app.current_company_id()
    and (requester_user_id = app.current_user_id() or app.current_user_manages_requests())
  );

-- ── hr_request_comments: follow the request's visibility; append-only ─────────

grant select on public.hr_request_comments to app_api;
grant insert (id, company_id, request_id, author_user_id, body) on public.hr_request_comments to app_api;

drop policy if exists hr_request_comments_select on public.hr_request_comments;
create policy hr_request_comments_select on public.hr_request_comments
  for select to app_api
  using (
    company_id = app.current_company_id()
    and exists (
      select 1 from public.hr_requests r
      where r.company_id = hr_request_comments.company_id and r.id = hr_request_comments.request_id
    )
  );

drop policy if exists hr_request_comments_insert on public.hr_request_comments;
create policy hr_request_comments_insert on public.hr_request_comments
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and author_user_id = app.current_user_id()
    and exists (
      select 1 from public.hr_requests r
      where r.company_id = hr_request_comments.company_id and r.id = hr_request_comments.request_id
    )
  );
