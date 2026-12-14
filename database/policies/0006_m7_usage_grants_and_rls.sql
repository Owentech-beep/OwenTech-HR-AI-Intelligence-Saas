-- M7 grants and Row Level Security for plans, entitlements and usage (M7 plan §6, ADR-004).
--
-- Same rules as 0001–0005: RLS enabled and FORCED; Supabase's PostgREST roles get nothing.
--
-- app_api may:   read the unit-rate list; call the tenant functions (company_usage_state,
--                usage_record_crossings, company_dashboard), which check membership/role themselves; call the
--                platform functions, which check platform admin themselves.
-- app_api may NOT: read or write usage_blocks, usage_alerts or usage_events directly (beyond the M5 insert);
--                write tenant_subscriptions; set units, unit rates or the allowance flag on usage_events (the
--                0016 trigger sets them).
-- app_worker:    read model prices and unit rates; insert document_embedding usage events for the job's
--                company, with no user.
-- Internal helpers (company_limits, company_seat_counts, company_units_used, company_block_units,
-- check_seat_cap, default_plan_id, usage_period_*) are granted to nobody: only the functions above call them.
-- Safe to re-run: revoke/grant are idempotent; policies are dropped and recreated (no data is touched).

revoke all on table public.ai_unit_rates, public.usage_blocks, public.usage_alerts
from public, anon, authenticated, service_role;

alter table public.ai_unit_rates  enable row level security;
alter table public.ai_unit_rates  force row level security;
alter table public.usage_blocks   enable row level security;
alter table public.usage_blocks   force row level security;
alter table public.usage_alerts   enable row level security;
alter table public.usage_alerts   force row level security;

-- ── Functions ────────────────────────────────────────────────────────────────

revoke all on function app.usage_events_before_insert() from public;
revoke all on function app.default_plan_id() from public;
revoke all on function app.companies_before_insert_plan() from public;
revoke all on function app.companies_after_insert_subscription() from public;
revoke all on function app.usage_period_start(timestamptz) from public;
revoke all on function app.usage_period_end(timestamptz) from public;
revoke all on function app.company_limits(uuid) from public;
revoke all on function app.company_seat_counts(uuid) from public;
revoke all on function app.company_units_used(uuid, timestamptz, timestamptz) from public;
revoke all on function app.company_block_units(uuid, timestamptz) from public;
revoke all on function app.require_current_member(text[]) from public;
revoke all on function app.check_seat_cap(uuid, uuid, uuid, boolean) from public;
revoke all on function app.company_invitations_seat_guard() from public;
revoke all on function app.company_memberships_seat_guard() from public;
revoke all on function app.company_usage_state() from public;
revoke all on function app.usage_record_crossings(text) from public;
revoke all on function app.company_dashboard() from public;
revoke all on function app.platform_usage_overview(text) from public;
revoke all on function app.platform_set_subscription(uuid, text, integer, text, integer, integer, text) from public;
revoke all on function app.platform_add_usage_block(uuid, integer, text, text) from public;
revoke all on function app.platform_list_usage_blocks(uuid) from public;
revoke all on function app.platform_void_usage_block(uuid, uuid, text) from public;
revoke all on function app.platform_health() from public;

-- Trigger functions (restated for the roles whose writes fire them, as in 0004/0005).
grant execute on function app.usage_events_before_insert() to app_api, app_worker;
grant execute on function app.company_invitations_seat_guard() to app_api;
grant execute on function app.company_memberships_seat_guard() to app_api;

grant execute on function app.company_usage_state() to app_api;
grant execute on function app.usage_record_crossings(text) to app_api;
grant execute on function app.company_dashboard() to app_api;
grant execute on function app.platform_usage_overview(text) to app_api;
grant execute on function app.platform_set_subscription(uuid, text, integer, text, integer, integer, text) to app_api;
grant execute on function app.platform_add_usage_block(uuid, integer, text, text) to app_api;
grant execute on function app.platform_list_usage_blocks(uuid) to app_api;
grant execute on function app.platform_void_usage_block(uuid, uuid, text) to app_api;
grant execute on function app.platform_health() to app_api;

-- ── ai_unit_rates: a global rate list, read-only ─────────────────────────────

grant select on public.ai_unit_rates to app_api, app_worker;

drop policy if exists ai_unit_rates_read on public.ai_unit_rates;
create policy ai_unit_rates_read on public.ai_unit_rates for select to app_api, app_worker using (true);

-- ── usage_blocks / usage_alerts: no direct access (functions only) ───────────
-- RLS is on with no policy for app_api or app_worker, so any accidental grant still returns nothing.

-- ── Worker: price list and document-embedding metering ───────────────────────

grant select on public.ai_model_prices to app_worker;

drop policy if exists ai_model_prices_worker_read on public.ai_model_prices;
create policy ai_model_prices_worker_read on public.ai_model_prices for select to app_worker using (true);

grant insert (
  company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, output_tokens,
  cache_read_tokens, cache_write_tokens, estimated_cost_usd, estimated_cost_zar, latency_ms, outcome,
  idempotency_key
) on public.usage_events to app_worker;

drop policy if exists usage_events_worker_insert on public.usage_events;
create policy usage_events_worker_insert on public.usage_events
  for insert to app_worker
  with check (
    company_id = app.current_company_id()
    and user_id is null
    and event_type = 'document_embedding'
  );

-- The API keeps its M5 insert policy; it may not record document embeddings (worker only).
drop policy if exists usage_events_api_insert on public.usage_events;
create policy usage_events_api_insert on public.usage_events
  for insert to app_api
  with check (
    company_id = app.current_company_id()
    and (user_id is null or user_id = app.current_user_id())
    and event_type in ('chat_completion', 'query_embedding')
  );
