-- 0165 created credit_unit_migrations (the repeg_50x guard) without row level security.
-- Its revoke already shuts out anon and authenticated, but Supabase's default privileges
-- make RLS the boundary every public table relies on. No policies: only service_role
-- (which bypasses RLS) and the migration itself ever touch it. Idempotent.

alter table public.credit_unit_migrations enable row level security;
