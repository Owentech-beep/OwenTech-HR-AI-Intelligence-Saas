-- 0018 Conversation retention (M9 plan §4 item 3, Technical Spec §12 "avoid storing chat data indefinitely by
-- default"). Approved by Owen 2026-12-15: a scheduled worker job deletes conversations with no activity for
-- CONVERSATION_RETENTION_MONTHS (default 12), with their messages, citations and feedback.
--
-- Kept on purpose:
--   * Conversations linked to an HR request (the request points at the conversation or at the escalated answer).
--     They are kept as long as the request exists. HR requests themselves are out of scope (Owen, 2026-12-15).
--   * usage_events (billing and cost history; they carry no chat text and no message link).
--   * audit_events: one row per company per run, with counts only.
--
-- Additive only: a new index and a worker-only function. Safe to re-run.

-- The job looks for the oldest inactive conversations across all companies.
create index if not exists conversations_last_message_idx on public.conversations (last_message_at);

-- Deletes up to p_batch_size expired conversations (oldest first) and returns, per company, how many
-- conversations and messages were deleted. Rows locked by another worker are skipped. Raises 22023 for a
-- retention outside 1..120 months.
create or replace function app.purge_expired_conversations(p_retention_months integer, p_batch_size integer)
  returns table (company_id uuid, conversations integer, messages integer)
  language plpgsql volatile security definer
  set search_path = ''
as $$
#variable_conflict use_column
declare
  v_batch  integer := greatest(least(coalesce(p_batch_size, 200), 1000), 1);
  v_ids    uuid[];
begin
  if p_retention_months is null or p_retention_months < 1 or p_retention_months > 120 then
    raise exception 'retention months must be between 1 and 120' using errcode = '22023';
  end if;

  select coalesce(array_agg(x.id), '{}') into v_ids
  from (
    select c.id
    from public.conversations c
    where c.last_message_at < now() - make_interval(months => p_retention_months)
      and not exists (
        select 1 from public.hr_requests r
        where r.company_id = c.company_id and r.conversation_id = c.id)
      and not exists (
        select 1 from public.hr_requests r
        join public.messages m on m.company_id = r.company_id and m.id = r.source_message_id
        where m.company_id = c.company_id and m.conversation_id = c.id)
    order by c.last_message_at
    limit v_batch
    for update of c skip locked
  ) x;

  if cardinality(v_ids) = 0 then
    return;
  end if;

  delete from public.message_feedback f
    using public.messages m
    where m.company_id = f.company_id and m.id = f.message_id and m.conversation_id = any (v_ids);
  delete from public.message_citations ct
    using public.messages m
    where m.company_id = ct.company_id and m.id = ct.message_id and m.conversation_id = any (v_ids);

  -- Messages and their conversations go in one statement: the foreign keys are checked at its end.
  return query
  with dm as (
    delete from public.messages m where m.conversation_id = any (v_ids) returning m.company_id
  ), dc as (
    delete from public.conversations c where c.id = any (v_ids) returning c.company_id
  ), per_company as (
    select dc.company_id, count(*)::integer as conversations from dc group by dc.company_id
  ), per_company_messages as (
    select dm.company_id, count(*)::integer as messages from dm group by dm.company_id
  ), audit as (
    insert into public.audit_events (company_id, actor_user_id, action, target_type, metadata_json)
    select p.company_id, null, 'assistant.conversations_expired', 'conversation',
           jsonb_build_object(
             'conversations', p.conversations,
             'messages', coalesce(pm.messages, 0),
             'retentionMonths', p_retention_months)
    from per_company p
    left join per_company_messages pm on pm.company_id = p.company_id
    returning 1
  )
  select p.company_id, p.conversations, coalesce(pm.messages, 0)
  from per_company p
  left join per_company_messages pm on pm.company_id = p.company_id;
end
$$;
