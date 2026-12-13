-- 0015 HR requests and comments (M6 plan §4–§5, Technical Spec §5 hr_requests, PRD §5.4).
--
-- Employees raise requests (from the assistant's abstention card or the portal); company admins and HR
-- managers triage, assign, comment and resolve them. Request text is employee-written data: it is never sent to
-- an AI provider and never put in emails or logs.
--
-- Integrity is enforced here, not only in the API:
--   * per-company request numbers (#1, #2…) assigned by a trigger (serialised per company);
--   * requester and assignee must be members of the same company (composite FKs to company_memberships);
--   * the assignee must be an ACTIVE company_admin or hr_manager;
--   * a guard trigger fixes the immutable columns, the status machine and what a requester (non-HR) may change;
--   * comments are append-only.
-- Grants and RLS are in database/policies/0005_m6_hr_requests_grants_and_rls.sql.
--
-- Error codes raised (mapped by the API):
--   OTHR1  invalid status transition
--   OTHR2  change not allowed for this caller (requester changing HR fields, immutable column)
--   OTHR3  assignee is not an active admin / HR manager of the company

-- ── Company setting ──────────────────────────────────────────────────────────

alter table public.companies
  add column if not exists hr_request_emails boolean not null default true;

-- ── Helper: does the current user manage HR requests in the current company? ──
-- SECURITY DEFINER so RLS policies can call it without depending on membership policies; it only ever answers
-- for the caller (app.current_user_id()) in the current company.

create or replace function app.current_user_manages_requests() returns boolean
  language sql stable security definer
  set search_path = ''
as $$
  select exists (
    select 1 from public.company_memberships m
    where m.company_id = app.current_company_id()
      and m.user_id = app.current_user_id()
      and m.status = 'active'
      and m.role in ('company_admin', 'hr_manager')
  )
$$;
revoke all on function app.current_user_manages_requests() from public;

-- ── hr_requests ──────────────────────────────────────────────────────────────

create table if not exists public.hr_requests (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references public.companies (id),
  number               integer not null check (number > 0),
  requester_user_id    uuid not null,
  assigned_to_user_id  uuid,
  conversation_id      uuid,
  source_message_id    uuid,
  subject              text not null check (char_length(subject) between 3 and 150),
  description          text not null check (char_length(description) <= 4000),
  category             text not null check (category in (
                         'leave', 'pay_and_benefits', 'working_hours', 'policies', 'documents_and_letters',
                         'onboarding', 'workplace_concern', 'other')),
  priority             text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status               text not null default 'open' check (status in (
                         'open', 'triaged', 'in_progress', 'waiting_for_employee', 'resolved', 'closed')),
  source               text not null check (source in ('assistant', 'employee_portal', 'admin')),
  due_at               timestamptz,
  first_response_at    timestamptz,
  resolved_at          timestamptz,
  closed_at            timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint hr_requests_company_id_id_key unique (company_id, id),
  constraint hr_requests_company_number_key unique (company_id, number),
  constraint hr_requests_source_message_key unique (source_message_id),
  constraint hr_requests_requester_fk foreign key (company_id, requester_user_id)
    references public.company_memberships (company_id, user_id),
  constraint hr_requests_assignee_fk foreign key (company_id, assigned_to_user_id)
    references public.company_memberships (company_id, user_id),
  constraint hr_requests_conversation_fk foreign key (company_id, conversation_id)
    references public.conversations (company_id, id),
  constraint hr_requests_source_message_fk foreign key (company_id, source_message_id)
    references public.messages (company_id, id),
  constraint hr_requests_source_shape check (
    (source = 'assistant') = (source_message_id is not null)
  )
);
create index if not exists hr_requests_queue_idx
  on public.hr_requests (company_id, status, created_at desc);
create index if not exists hr_requests_requester_idx
  on public.hr_requests (company_id, requester_user_id, created_at desc);
create index if not exists hr_requests_assignee_idx
  on public.hr_requests (company_id, assigned_to_user_id) where assigned_to_user_id is not null;

-- Insert: number assignment (serialised per company with a transaction advisory lock) and a clean start.
-- SECURITY DEFINER because the caller's RLS view (own requests only, for employees) can't see the company's
-- highest number.
create or replace function app.hr_requests_before_insert() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('hr_requests:' || new.company_id::text, 0));
  select coalesce(max(r.number), 0) + 1 into new.number
  from public.hr_requests r where r.company_id = new.company_id;
  new.status := 'open';
  new.first_response_at := null;
  new.resolved_at := null;
  new.closed_at := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end
$$;
revoke all on function app.hr_requests_before_insert() from public;

-- Update guard: immutable columns, status machine, requester limits, assignee rule.
create or replace function app.hr_requests_guard() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
declare
  manager boolean := app.current_user_manages_requests();
  ok boolean;
begin
  if new.company_id is distinct from old.company_id
     or new.number is distinct from old.number
     or new.requester_user_id is distinct from old.requester_user_id
     or new.conversation_id is distinct from old.conversation_id
     or new.source_message_id is distinct from old.source_message_id
     or new.source is distinct from old.source
     or new.created_at is distinct from old.created_at then
    raise exception 'immutable hr_request column' using errcode = 'OTHR2';
  end if;

  if old.status = 'closed' then
    raise exception 'closed requests cannot change' using errcode = 'OTHR1';
  end if;

  if not manager then
    -- A requester may only withdraw (close) an unresolved request, or reopen one by replying.
    if old.requester_user_id is distinct from app.current_user_id() then
      raise exception 'not allowed' using errcode = 'OTHR2';
    end if;
    if new.assigned_to_user_id is distinct from old.assigned_to_user_id
       or new.subject is distinct from old.subject
       or new.description is distinct from old.description
       or new.category is distinct from old.category
       or new.priority is distinct from old.priority
       or new.due_at is distinct from old.due_at
       or new.first_response_at is distinct from old.first_response_at then
      raise exception 'requesters cannot change HR fields' using errcode = 'OTHR2';
    end if;
    if new.status is distinct from old.status then
      ok := (new.status = 'closed' and old.status in ('open', 'triaged', 'in_progress', 'waiting_for_employee'))
         or (new.status = 'in_progress' and old.status = 'waiting_for_employee')
         or (new.status = 'in_progress' and old.status = 'resolved'
             and old.resolved_at is not null and old.resolved_at > now() - interval '14 days');
      if not ok then
        raise exception 'invalid status transition' using errcode = 'OTHR1';
      end if;
    end if;
  elsif new.status is distinct from old.status then
    ok := case old.status
      when 'open' then new.status in ('triaged', 'in_progress', 'resolved', 'closed')
      when 'triaged' then new.status in ('in_progress', 'waiting_for_employee', 'resolved', 'closed')
      when 'in_progress' then new.status in ('waiting_for_employee', 'resolved', 'closed')
      when 'waiting_for_employee' then new.status in ('in_progress', 'resolved', 'closed')
      when 'resolved' then new.status in ('closed', 'in_progress')
      else false
    end;
    if not ok then
      raise exception 'invalid status transition' using errcode = 'OTHR1';
    end if;
  end if;

  if new.assigned_to_user_id is not null
     and new.assigned_to_user_id is distinct from old.assigned_to_user_id
     and not exists (
       select 1 from public.company_memberships m
       where m.company_id = new.company_id and m.user_id = new.assigned_to_user_id
         and m.status = 'active' and m.role in ('company_admin', 'hr_manager')
     ) then
    raise exception 'assignee must be an active admin or HR manager' using errcode = 'OTHR3';
  end if;

  -- Timestamps follow the status.
  if new.status is distinct from old.status then
    if new.status = 'resolved' then new.resolved_at := now(); end if;
    if old.status = 'resolved' and new.status <> 'closed' then new.resolved_at := null; end if;
    if new.status = 'closed' then new.closed_at := now(); end if;
  end if;
  new.updated_at := now();
  return new;
end
$$;
revoke all on function app.hr_requests_guard() from public;

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgname = 'hr_requests_before_insert' and tgrelid = 'public.hr_requests'::regclass
  ) then
    create trigger hr_requests_before_insert before insert on public.hr_requests
      for each row execute function app.hr_requests_before_insert();
  end if;
  if not exists (
    select 1 from pg_trigger where tgname = 'hr_requests_guard' and tgrelid = 'public.hr_requests'::regclass
  ) then
    create trigger hr_requests_guard before update on public.hr_requests
      for each row execute function app.hr_requests_guard();
  end if;
end
$$;

-- ── hr_request_comments (append-only) ────────────────────────────────────────

create table if not exists public.hr_request_comments (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies (id),
  request_id      uuid not null,
  author_user_id  uuid not null,
  body            text not null check (char_length(body) between 1 and 4000),
  created_at      timestamptz not null default now(),
  constraint hr_request_comments_company_id_id_key unique (company_id, id),
  constraint hr_request_comments_request_fk foreign key (company_id, request_id)
    references public.hr_requests (company_id, id),
  constraint hr_request_comments_author_fk foreign key (company_id, author_user_id)
    references public.company_memberships (company_id, user_id)
);
create index if not exists hr_request_comments_request_idx
  on public.hr_request_comments (company_id, request_id, created_at);

-- No comments on closed requests.
create or replace function app.hr_request_comments_guard() returns trigger
  language plpgsql security definer
  set search_path = ''
as $$
begin
  if exists (
    select 1 from public.hr_requests r
    where r.company_id = new.company_id and r.id = new.request_id and r.status = 'closed'
  ) then
    raise exception 'closed requests cannot be commented on' using errcode = 'OTHR1';
  end if;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.hr_request_comments_guard() from public;

do $$
begin
  if not exists (
    select 1 from pg_trigger where tgname = 'hr_request_comments_guard'
      and tgrelid = 'public.hr_request_comments'::regclass
  ) then
    create trigger hr_request_comments_guard before insert on public.hr_request_comments
      for each row execute function app.hr_request_comments_guard();
  end if;
end
$$;

-- ── Email recipients for the worker ──────────────────────────────────────────
-- The worker (app_worker) has no access to user_profiles. This returns the email of each given user who is an
-- ACTIVE member of the current company (the job's company), and nothing for anyone else.

create or replace function app.member_emails(p_user_ids uuid[])
  returns table (user_id uuid, email text)
  language sql stable security definer
  set search_path = ''
as $$
  select p.id, p.email
  from public.user_profiles p
  join public.company_memberships m on m.user_id = p.id
  where m.company_id = app.current_company_id()
    and m.status = 'active'
    and p.id = any (p_user_ids)
$$;
revoke all on function app.member_emails(uuid[]) from public;
