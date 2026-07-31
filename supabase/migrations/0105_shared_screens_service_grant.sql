-- 0092 granted shared_screens to anon/authenticated but omitted service_role
-- (the 0066 lesson, again): the public-screen SSR route reads through
-- serverSupabaseServiceRole, which bypasses RLS but still needs a table GRANT,
-- so /api/public-screen/* 500'd with an opaque 42501 while the browser paths
-- (publishable key, authenticated role) worked fine.
grant select on table public.shared_screens to service_role;
