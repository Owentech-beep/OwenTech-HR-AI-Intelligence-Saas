-- 0014 HR assistant (M5 plan §4.3, Technical Spec §5 and §8, ADR-005).
--
-- * conversations / messages / message_citations / message_feedback hold the private chat. Every row carries
--   company_id, and child rows point at their parent through the composite key (company_id, id), so a row can
--   never reference another company's conversation, message or document.
-- * Conversations are private to their owner (RLS in policy 0004 keys on company AND user).
-- * "One answer at a time per conversation" is enforced here: at most one `pending` user message per
--   conversation (partial unique index). Idempotency: (conversation_id, client_message_id) is unique.
-- * Citations keep a snapshot (section, page, <=600-char snippet, document version) because a cited document
--   may later be replaced or archived and its chunks deleted. chunk_id is therefore a plain reference.
-- * ai_model_prices is a global, versioned price list. Cost is calculated from the row active at call time and
--   that row's id is stored on the usage event, so a call can never go unpriced or be re-priced later.
-- * usage_events is append-only for the API (no update/delete grants; policy 0004). M7 reads it for quotas.
-- Safe to re-run: create-if-missing only; seed rows insert only when absent. Nothing drops or rewrites data.

-- ── ai_model_prices (global, not tenant data) ────────────────────────────────

create table if not exists public.ai_model_prices (
  id                         uuid primary key default gen_random_uuid(),
  provider                   text not null check (provider in ('anthropic', 'voyage')),
  model_id                   text not null check (model_id ~ '^[a-z0-9][a-z0-9.-]{1,63}$'),
  input_usd_per_mtok         numeric(12, 6) not null check (input_usd_per_mtok >= 0),
  output_usd_per_mtok        numeric(12, 6) not null default 0 check (output_usd_per_mtok >= 0),
  cache_read_usd_per_mtok    numeric(12, 6) not null default 0 check (cache_read_usd_per_mtok >= 0),
  cache_write_usd_per_mtok   numeric(12, 6) not null default 0 check (cache_write_usd_per_mtok >= 0),
  usd_zar_rate               numeric(12, 4) not null check (usd_zar_rate > 0),
  source_note                text not null check (char_length(source_note) between 1 and 300),
  effective_from             timestamptz not null,
  effective_to               timestamptz,
  created_at                 timestamptz not null default now(),
  constraint ai_model_prices_version_key unique (provider, model_id, effective_from),
  constraint ai_model_prices_dates check (effective_to is null or effective_to > effective_from)
);

-- Seed prices (USD per million tokens). Claude: cost model checked 2026-12-11 (cache read = 0.1x input,
-- 5-minute cache write = 1.25x input). Haiku 5.5 prices apply to prompts up to 100K tokens; M5 prompts are
-- far smaller (question + <=6 passages + <=6,000 chars of history). Voyage: docs.voyageai.com/docs/pricing
-- read 2026-12-13 (first 200M tokens free per account; the list price is recorded so cost stays visible).
-- USD/ZAR 17.4699 from the cost model (11 Dec 2026).
insert into public.ai_model_prices
  (provider, model_id, input_usd_per_mtok, output_usd_per_mtok, cache_read_usd_per_mtok,
   cache_write_usd_per_mtok, usd_zar_rate, source_note, effective_from)
select * from (values
  ('anthropic', 'claude-haiku-5-5',  0.10::numeric,  0.50::numeric, 0.01::numeric,  0.125::numeric,
   17.4699::numeric, 'Anthropic list price, cost model 2026-12-11', timestamptz '2026-12-01 00:00:00+00'),
  ('anthropic', 'claude-sonnet-5-5', 2.00::numeric, 10.00::numeric, 0.10::numeric,  2.50::numeric,
   17.4699::numeric, 'Anthropic list price, cost model 2026-12-11', timestamptz '2026-12-01 00:00:00+00'),
  ('voyage',    'voyage-4-lite',     0.02::numeric,  0.00::numeric, 0.00::numeric,  0.00::numeric,
   17.4699::numeric, 'Voyage pricing page 2026-12-13 (200M free tokens per account)',
   timestamptz '2026-12-01 00:00:00+00')
) as seed (provider, model_id, input_usd_per_mtok, output_usd_per_mtok, cache_read_usd_per_mtok,
           cache_write_usd_per_mtok, usd_zar_rate, source_note, effective_from)
where not exists (
  select 1 from public.ai_model_prices p
  where p.provider = seed.provider and p.model_id = seed.model_id and p.effective_from = seed.effective_from
);

-- ── conversations ────────────────────────────────────────────────────────────

create table if not exists public.conversations (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies (id),
  user_id          uuid not null references public.user_profiles (id),
  title            text not null check (char_length(title) between 1 and 80),
  status           text not null default 'active' check (status in ('active', 'archived')),
  last_message_at  timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint conversations_company_id_id_key unique (company_id, id)
);
create index if not exists conversations_owner_recent_idx
  on public.conversations (company_id, user_id, status, last_message_at desc);

-- ── messages ─────────────────────────────────────────────────────────────────

create table if not exists public.messages (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.companies (id),
  conversation_id     uuid not null,
  user_id             uuid references public.user_profiles (id),
  role                text not null check (role in ('user', 'assistant')),
  content             text not null check (char_length(content) between 1 and 8000),
  client_message_id   uuid,
  reply_to_id         uuid,
  status              text not null default 'complete' check (status in ('pending', 'complete', 'failed')),
  outcome             text check (outcome in ('answered', 'abstained')),
  abstain_reason      text check (abstain_reason in (
                        'no_evidence', 'not_in_documents', 'conflicting', 'outdated', 'hr_decision',
                        'sensitive_matter', 'invalid_citation', 'uncited', 'invalid_output', 'refused')),
  suggest_hr_contact  boolean not null default false,
  model_id            text check (model_id is null or model_id ~ '^[a-z0-9][a-z0-9.-]{1,63}$'),
  route               text check (route in ('fast', 'quality', 'none')),
  route_reason        text check (route_reason is null or route_reason ~ '^[a-z_]{1,40}(,[a-z_]{1,40}){0,3}$'),
  prompt_version      text check (prompt_version is null or prompt_version ~ '^[a-z0-9-]{1,40}$'),
  input_tokens        integer check (input_tokens is null or input_tokens >= 0),
  output_tokens       integer check (output_tokens is null or output_tokens >= 0),
  latency_ms          integer check (latency_ms is null or latency_ms >= 0),
  created_at          timestamptz not null default now(),
  constraint messages_company_id_id_key unique (company_id, id),
  constraint messages_conversation_fk foreign key (company_id, conversation_id)
    references public.conversations (company_id, id),
  constraint messages_reply_to_fk foreign key (company_id, reply_to_id)
    references public.messages (company_id, id),
  constraint messages_client_id_key unique (conversation_id, client_message_id),
  -- A user message is written by its user with a client id; an assistant message has no user and answers one
  -- user message, carries an outcome and is never pending.
  constraint messages_role_shape check (
    (role = 'user' and user_id is not null and client_message_id is not null and reply_to_id is null
       and outcome is null and abstain_reason is null and model_id is null)
    or
    (role = 'assistant' and user_id is null and client_message_id is null and reply_to_id is not null
       and status = 'complete' and outcome is not null)
  ),
  constraint messages_abstain_shape check (
    (outcome = 'abstained' and abstain_reason is not null)
    or (outcome is distinct from 'abstained' and abstain_reason is null)
  )
);
-- One answer in progress per conversation (409 CONVERSATION_BUSY in the API).
create unique index if not exists messages_one_pending_per_conversation
  on public.messages (conversation_id) where status = 'pending';
-- At most one assistant reply per user message.
create unique index if not exists messages_one_reply_per_question
  on public.messages (reply_to_id) where reply_to_id is not null;
create index if not exists messages_conversation_created_idx
  on public.messages (company_id, conversation_id, created_at);

-- ── message_citations ────────────────────────────────────────────────────────

create table if not exists public.message_citations (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies (id),
  message_id        uuid not null,
  document_id       uuid not null,
  document_version  integer not null check (document_version between 1 and 10000),
  chunk_id          uuid not null,
  citation_label    text not null check (citation_label ~ '^S[1-9]$'),
  section_title     text check (section_title is null or char_length(section_title) <= 300),
  page_number       integer check (page_number is null or page_number > 0),
  snippet           text not null check (char_length(snippet) between 1 and 600),
  created_at        timestamptz not null default now(),
  constraint message_citations_message_fk foreign key (company_id, message_id)
    references public.messages (company_id, id),
  constraint message_citations_document_fk foreign key (company_id, document_id)
    references public.knowledge_documents (company_id, id),
  constraint message_citations_label_key unique (message_id, citation_label)
);
create index if not exists message_citations_company_message_idx
  on public.message_citations (company_id, message_id);

-- ── message_feedback ─────────────────────────────────────────────────────────

create table if not exists public.message_feedback (
  message_id  uuid primary key,
  company_id  uuid not null references public.companies (id),
  user_id     uuid not null references public.user_profiles (id),
  rating      text not null check (rating in ('helpful', 'not_helpful')),
  reason      text check (reason in ('incorrect', 'not_relevant', 'unclear', 'other')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint message_feedback_message_fk foreign key (company_id, message_id)
    references public.messages (company_id, id),
  constraint message_feedback_reason_shape check (rating = 'not_helpful' or reason is null)
);

-- Feedback only on assistant messages.
create or replace function app.message_feedback_guard() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.messages m
    where m.company_id = new.company_id and m.id = new.message_id and m.role = 'assistant'
  ) then
    raise exception 'feedback is only allowed on assistant messages' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
revoke all on function app.message_feedback_guard() from public;

-- ── usage_events ─────────────────────────────────────────────────────────────

create table if not exists public.usage_events (
  id                        uuid primary key default gen_random_uuid(),
  company_id                uuid not null references public.companies (id),
  user_id                   uuid references public.user_profiles (id),
  event_type                text not null check (event_type in ('chat_completion', 'query_embedding')),
  provider                  text not null check (provider in ('anthropic', 'voyage')),
  model_id                  text not null check (model_id ~ '^[a-z0-9][a-z0-9.-]{1,63}$'),
  ai_model_price_id         uuid not null references public.ai_model_prices (id),
  input_tokens              integer not null check (input_tokens >= 0),
  output_tokens             integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens         integer not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens        integer not null default 0 check (cache_write_tokens >= 0),
  estimated_cost_usd        numeric(14, 6) not null check (estimated_cost_usd >= 0),
  estimated_cost_zar        numeric(14, 6) not null check (estimated_cost_zar >= 0),
  standard_units_consumed   numeric(14, 4),
  latency_ms                integer check (latency_ms is null or latency_ms >= 0),
  outcome                   text check (outcome is null or outcome ~ '^[a-z_]{1,40}$'),
  idempotency_key           text not null check (idempotency_key ~ '^[a-z-]{1,20}:[0-9a-f-]{36}$'),
  created_at                timestamptz not null default now(),
  constraint usage_events_idempotency_key unique (company_id, idempotency_key)
);
create index if not exists usage_events_company_created_idx
  on public.usage_events (company_id, created_at desc);

-- ── triggers ─────────────────────────────────────────────────────────────────

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'conversations_touch_updated_at' and tgrelid = 'public.conversations'::regclass
  ) then
    create trigger conversations_touch_updated_at before update on public.conversations
      for each row execute function app.touch_updated_at();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'message_feedback_touch_updated_at' and tgrelid = 'public.message_feedback'::regclass
  ) then
    create trigger message_feedback_touch_updated_at before update on public.message_feedback
      for each row execute function app.touch_updated_at();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgname = 'message_feedback_assistant_only' and tgrelid = 'public.message_feedback'::regclass
  ) then
    create trigger message_feedback_assistant_only before insert or update on public.message_feedback
      for each row execute function app.message_feedback_guard();
  end if;
end
$$;
