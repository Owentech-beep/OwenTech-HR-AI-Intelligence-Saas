-- M8 grants and Row Level Security for incidents and alert delivery (M8 plan §6, ADR-008).
--
-- Same rules as 0001–0006: RLS enabled and FORCED; Supabase's PostgREST roles get nothing.
-- Incidents are OwenTech's operational data. No role gets table privileges or policies here, so no tenant
-- (or anyone with an API/worker login) can read or change them directly: everything goes through functions.
--
-- app_api may:    record incidents; call the platform functions (each checks platform admin itself).
-- app_worker may: record incidents; claim and finish outbox rows (the notifier).
-- incident_backoff_seconds is an internal helper granted to nobody.
-- Safe to re-run: revoke/grant are idempotent.

revoke all on table public.incident_event_types, public.system_incidents, public.notification_outbox
from public, anon, authenticated, service_role;

alter table public.incident_event_types enable row level security;
alter table public.incident_event_types force row level security;
alter table public.system_incidents     enable row level security;
alter table public.system_incidents     force row level security;
alter table public.notification_outbox  enable row level security;
alter table public.notification_outbox  force row level security;

revoke all on function app.incident_backoff_seconds(integer) from public;
revoke all on function app.record_incident(text, text, text, uuid) from public;
revoke all on function app.claim_outbox(text, integer) from public;
revoke all on function app.finish_outbox(uuid, boolean, text) from public;
revoke all on function app.platform_list_incidents(text) from public;
revoke all on function app.platform_resolve_incident(uuid, text, text) from public;
revoke all on function app.platform_retry_alert(uuid, text) from public;

grant execute on function app.record_incident(text, text, text, uuid) to app_api, app_worker;
grant execute on function app.claim_outbox(text, integer) to app_worker;
grant execute on function app.finish_outbox(uuid, boolean, text) to app_worker;
grant execute on function app.platform_list_incidents(text) to app_api;
grant execute on function app.platform_resolve_incident(uuid, text, text) to app_api;
grant execute on function app.platform_retry_alert(uuid, text) to app_api;
-- platform_health and usage_record_crossings keep their 0006 grants (create or replace keeps privileges).
