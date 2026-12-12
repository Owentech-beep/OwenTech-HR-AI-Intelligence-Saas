-- 0003 Audit log (Technical Spec §5 audit_events). Append-only for the API role: INSERT + SELECT only
-- (grants are in database/policies/0010_grants_and_rls.sql). metadata_json is allowlisted by the API.
-- Safe to re-run: create-if-missing only.

create table if not exists public.audit_events (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid references public.companies (id),          -- null for platform-wide events
  actor_user_id  uuid,                                            -- null for system actions; no FK so
                                                                  -- audit survives user deletion
  action         text not null check (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target_type    text check (target_type is null or char_length(target_type) <= 64),
  target_id      uuid,
  metadata_json  jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata_json) = 'object'),
  request_id     text check (request_id is null or char_length(request_id) <= 64),
  created_at     timestamptz not null default now()
);

create index if not exists audit_events_company_created_idx on public.audit_events (company_id, created_at desc);
create index if not exists audit_events_action_created_idx on public.audit_events (action, created_at desc);

-- Belt and braces: even a role that somehow gets UPDATE/DELETE cannot change history.
create or replace function app.audit_events_immutable() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  raise exception 'audit_events is append-only' using errcode = 'P0001';
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'audit_events_no_update_delete' and tgrelid = 'public.audit_events'::regclass
  ) then
    create trigger audit_events_no_update_delete
      before update or delete on public.audit_events
      for each row execute function app.audit_events_immutable();
  end if;
end
$$;
