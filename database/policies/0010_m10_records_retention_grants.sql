-- M10 grants for records retention (migration 0021).
--
-- Only the worker may delete expired HR requests and audit events; the API, tenants and Supabase's PostgREST
-- roles may not. No table grants change: the functions work as their owner. Safe to re-run.

revoke all on function app.purge_expired_hr_requests(integer, integer) from public;
grant execute on function app.purge_expired_hr_requests(integer, integer) to app_worker;

revoke all on function app.purge_expired_audit_events(integer, integer) from public;
grant execute on function app.purge_expired_audit_events(integer, integer) to app_worker;
