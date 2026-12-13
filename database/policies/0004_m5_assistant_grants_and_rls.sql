-- M5 grants and Row Level Security for the HR assistant (M5 plan §4.3, ADR-004, threat model T5).
--
-- Same rules as 0001–0003: RLS enabled and FORCED; policies key on app.current_company_id() and
-- app.current_user_id(), which are NULL when unset, so nothing matches (fail closed). Supabase's PostgREST
-- roles get nothing.
--
-- Privacy: a conversation, its messages, citations and feedback are visible ONLY to the person who owns the
-- conversation — within their company. Company admins and HR managers do not see employees' chats
-- (decisions-for-owen §5 default).
--
-- app_api may:  create/read/archive its own conversations; write the user's question and the assistant's
--               reply into its own conversations; set a question's status; add citations to its own messages;
--               upsert its own feedback; append usage events for the current company.
-- app_api may NOT: delete anything here; change a message's content, outcome or tokens after writing it;
--               update or delete usage events (append-only); read other people's conversations.
-- app_worker gets nothing in M5.
-- Safe to re-run: revoke/grant are idempotent; policies are dropped and recreated (no data is touched).

revoke all on table
  public.ai_model_prices, public.conversations, public.messages, public.message_citations,
  public.message_feedback, public.usage_events
from public, anon, authenticated, service_role;

alter table public.ai_model_prices    enable row level security;
alter table public.ai_model_prices    force row level security;
alter table public.conversations      enable row level security;
alter table public.conversations      force row level security;
alter table public.messages           enable row level security;
alter table public.messages           force row level security;
alter table public.message_citations  enable row level security;
alter table public.message_citations  force row level security;
alter table public.message_feedback   enable row level security;
alter table public.message_feedback   force row level security;
alter table public.usage_events       enable row level security;
alter table public.usage_events       force row level security;

grant execute on function app.message_feedback_guard() to app_api;

-- ── ai_model_prices: a public price list, read-only for the API ─────────────

grant select on public.ai_model_prices to app_api;

drop policy if exists ai_model_prices_read on public.ai_model_prices;
create policy ai_model_prices_read on public.ai_model_prices for select to app_api using (true);

-- ── conversations: owner only ────────────────────────────────────────────────

grant select on public.conversations to app_api;
grant insert (id, company_id, user_id, title) on public.conversations to app_api;
grant update (status, last_message_at) on public.conversations to app_api;

drop policy if exists conversations_owner_select on public.conversations;
create policy conversations_owner_select on public.conversations
  for select to app_api
  using (company_id = app.current_company_id() and user_id = app.current_user_id());

drop policy if exists conversations_owner_insert on public.conversations;
create policy conversations_owner_insert on public.conversations
  for insert to app_api
  with check (company_id = app.current_company_id() and user_id = app.current_user_id());

drop policy if exists conversations_owner_update on public.conversations;
create policy conversations_owner_update on public.conversations
  for update to app_api
  using (company_id = app.current_company_id() and user_id = app.current_user_id())
  with check (company_id = app.current_company_id() and user_id = app.current_user_id());

-- ── messages: only in conversations the current user owns ───────────────────

grant select on public.messages to app_api;
grant insert (
  id, company_id, conversation_id, user_id, role, content, client_message_id, reply_to_id, status, outcome,
  abstain_reason, suggest_hr_contact, model_id, route, route_reason, prompt_version, input_tokens,
  output_tokens, latency_ms
) on public.messages to app_api;
-- Only a question's status changes after it is written (pending → complete | failed, failed → pending).
grant update (status) on public.messages to app_api;

drop policy if exists messages_owner_select on public.messages;
create policy messages_owner_select on public.messages
  for select to app_api
  using (
    company_id = app.current_company_id()
    and exists (
      select 1 from public.conversations c
      where c.company_id = messages.company_id and c.id = messages.conversation_id
        and c.user_id = app.current_user_id()
    )
  );

drop policy if exists messages_owner_insert on public.messages;
create policy messages_owner_insert on public.messages
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and (user_id is null or user_id = app.current_user_id())
    and exists (
      select 1 from public.conversations c
      where c.company_id = messages.company_id and c.id = messages.conversation_id
        and c.user_id = app.current_user_id()
    )
  );

drop policy if exists messages_owner_update on public.messages;
create policy messages_owner_update on public.messages
  for update to app_api
  using (
    company_id = app.current_company_id() and role = 'user' and user_id = app.current_user_id()
  )
  with check (
    company_id = app.current_company_id() and role = 'user' and user_id = app.current_user_id()
  );

-- ── message_citations: through the message's conversation owner ─────────────

grant select on public.message_citations to app_api;
grant insert (
  company_id, message_id, document_id, document_version, chunk_id, citation_label, section_title,
  page_number, snippet
) on public.message_citations to app_api;

drop policy if exists message_citations_owner_select on public.message_citations;
create policy message_citations_owner_select on public.message_citations
  for select to app_api
  using (
    company_id = app.current_company_id()
    and exists (
      select 1 from public.messages m
      join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
      where m.company_id = message_citations.company_id and m.id = message_citations.message_id
        and c.user_id = app.current_user_id()
    )
  );

drop policy if exists message_citations_owner_insert on public.message_citations;
create policy message_citations_owner_insert on public.message_citations
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and exists (
      select 1 from public.messages m
      join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
      where m.company_id = message_citations.company_id and m.id = message_citations.message_id
        and m.role = 'assistant' and c.user_id = app.current_user_id()
    )
  );

-- ── message_feedback: the conversation owner's own rating ───────────────────

grant select on public.message_feedback to app_api;
grant insert (message_id, company_id, user_id, rating, reason) on public.message_feedback to app_api;
grant update (rating, reason) on public.message_feedback to app_api;

drop policy if exists message_feedback_owner_select on public.message_feedback;
create policy message_feedback_owner_select on public.message_feedback
  for select to app_api
  using (company_id = app.current_company_id() and user_id = app.current_user_id());

drop policy if exists message_feedback_owner_insert on public.message_feedback;
create policy message_feedback_owner_insert on public.message_feedback
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and user_id = app.current_user_id()
    and exists (
      select 1 from public.messages m
      join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
      where m.company_id = message_feedback.company_id and m.id = message_feedback.message_id
        and c.user_id = app.current_user_id()
    )
  );

drop policy if exists message_feedback_owner_update on public.message_feedback;
create policy message_feedback_owner_update on public.message_feedback
  for update to app_api
  using (company_id = app.current_company_id() and user_id = app.current_user_id())
  with check (company_id = app.current_company_id() and user_id = app.current_user_id());

-- ── usage_events: append-only metering for the current company ──────────────

grant insert (
  company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, estimated_cost_usd, estimated_cost_zar, latency_ms, outcome,
  idempotency_key
) on public.usage_events to app_api;

drop policy if exists usage_events_api_insert on public.usage_events;
create policy usage_events_api_insert on public.usage_events
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and (user_id is null or user_id = app.current_user_id())
  );
