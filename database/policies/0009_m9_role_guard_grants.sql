-- M9 grants for the tenancy role guards (migration 0020, security review L1).
--
-- The guard triggers run as the caller (app_api), so app_api needs to call the three helpers. Each helper only
-- ever answers about the caller in the current company. Safe to re-run: revoke/grant are idempotent.

revoke all on function app.current_user_company_role() from public;
revoke all on function app.current_user_can_invite_role(text) from public;
revoke all on function app.company_has_other_active_admin(uuid) from public;
grant execute on function app.current_user_company_role() to app_api;
grant execute on function app.current_user_can_invite_role(text) to app_api;
grant execute on function app.company_has_other_active_admin(uuid) to app_api;
