-- M9 grants for conversation retention (migration 0018).
--
-- Only the worker may delete expired conversations; the API, tenants and Supabase's PostgREST roles may not.
-- No table grants change: the function works as its owner. Safe to re-run: revoke/grant are idempotent.

revoke all on function app.purge_expired_conversations(integer, integer) from public;
grant execute on function app.purge_expired_conversations(integer, integer) to app_worker;
