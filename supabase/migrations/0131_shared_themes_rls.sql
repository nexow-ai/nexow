-- shared_themes: the one table in `public` that never had row level security.
--
-- 0037 created `shared_themes` and `user_theme_installs` and enabled RLS on
-- NEITHER. `user_theme_installs` was picked up incidentally by 0101, which does
-- `enable row level security` on every table in its guarded list before attaching
-- the aal2 policy. `shared_themes` was explicitly left OUT of that list — for the
-- right reason (it is read by other people, including signed-out ones, so an
-- aal2 predicate there would be evaluated against the wrong question) but with
-- the side effect that it is the only table in the schema still running with no
-- RLS at all.
--
-- WHY THAT IS NOT MERELY UNTIDY. Supabase's bootstrap sets
--   alter default privileges in schema public grant all on tables
--     to postgres, anon, authenticated, service_role
-- so a table created in `public` carries full DML for `anon` before any GRANT in
-- a migration is read. RLS is what turns those privileges into something scoped.
-- Without it, the anon key — which ships inside the client bundle and is public
-- by design — is enough to UPDATE or DELETE any row here through PostgREST. The
-- table is also in the `supabase_realtime` publication, so every row change fans
-- out to any subscriber.
--
-- Concretely, before this migration an anonymous caller could: wipe the historical
-- community theme registry; rewrite the `prefs` blob of somebody else's published
-- theme; inflate `install_count`; or INSERT a row naming any `profile_id` as its
-- author. That last one is the one that reaches beyond this table — 0081's
-- backfill reads `shared_themes.profile_id` straight into
-- `marketplace_assets.author_id`, so a forged row here is a forged authorship
-- claim in the marketplace catalogue if that backfill is ever re-run.
--
-- WHAT THIS TABLE IS NOW. Theme sharing moved onto the marketplace in 0081
-- (themes are the sixth asset kind) and 0081 backfilled every row into
-- `marketplace_assets`. Nothing in app/ or server/ reads or writes this table any
-- more — see the note in app/themes/contract.ts — but the rows are retained as
-- the record the backfill was derived from. So the correct posture is exactly
-- what 0101's comment already assumed it had: readable by anyone, writable by
-- no one.

alter table public.shared_themes enable row level security;

-- Public read, matching the pre-existing (unenforced) intent and keeping
-- `shared_themes_feed()` working — that function is `language sql` WITHOUT
-- `security definer`, so it runs as the caller and needs a policy of its own.
drop policy if exists "Shared themes are viewable by everyone" on public.shared_themes;
create policy "Shared themes are viewable by everyone"
  on public.shared_themes for select
  using (true);

-- Deliberately NO insert/update/delete policies. RLS denies any operation with no
-- matching policy, which leaves exactly one writer: `install_shared_theme`, which
-- is `security definer` and therefore bypasses RLS to bump `install_count`.
-- Revoking the privileges as well is belt-and-braces — it keeps the table
-- read-only even if a future migration adds a broad policy without thinking about
-- writes, and makes the grant explicit rather than inherited from the default.
revoke insert, update, delete on table public.shared_themes from anon, authenticated;
grant select on table public.shared_themes to anon, authenticated;
grant select, insert, update, delete on table public.shared_themes to service_role;
