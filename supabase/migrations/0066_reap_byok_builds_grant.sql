-- 0064 revoked PUBLIC execute on reap_expired_byok_builds() but never granted
-- service_role, so the widgets:build sweep's RPC call failed every minute with
-- "permission denied for function reap_expired_byok_builds". Idempotent repair
-- for databases that already applied 0064 before the grant was added there.

revoke all on function public.reap_expired_byok_builds() from public;
revoke all on function public.reap_expired_byok_builds() from anon;
revoke all on function public.reap_expired_byok_builds() from authenticated;
grant execute on function public.reap_expired_byok_builds() to service_role;
