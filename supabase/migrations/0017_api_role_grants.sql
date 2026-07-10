-- Fix "permission denied for table …" (42501) on projects where the Data API roles
-- lack explicit GRANTs. Newer Supabase projects no longer auto-expose tables to
-- anon / authenticated / service_role; our earlier migrations granted only
-- authenticated (and sometimes anon) but never service_role.
--
-- The Nuxt server uses NUXT_SUPABASE_SECRET_KEY (service_role) for public profile
-- SSR, bot execution, and encrypted credential vault routes. Without these grants
-- those endpoints 500 even though RLS policies are correct. Safe to re-run.
--
-- Apply via `supabase db push` (linked project) or paste in the Supabase SQL editor.

-- ── Public read (anonymous visitors + server-side SSR) ───────────────────────
grant select on table public.profiles to anon, service_role;

grant select on table public.profile_posts, public.profile_post_media to service_role;

grant select on table public.profile_follows, public.profile_post_likes, public.profile_post_comments
  to service_role;

-- ── Server-authoritative writes (service role bypasses RLS) ──────────────────
grant select, insert, update, delete on table public.bots to service_role;

grant select, insert, update, delete on table public.bot_runs to service_role;

grant select, insert on table public.bot_signals to service_role;

grant select, insert, update, delete on table public.bot_connections to service_role;

grant select, insert, delete on table public.sync_credentials to service_role;
