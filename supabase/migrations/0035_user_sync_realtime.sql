-- Publish user_sync for Realtime so a device learns "updates available" (and, when
-- clean, live-pulls) the instant another of the user's devices pushes — the "Live
-- after Save" cross-device behavior. sync_push() (0004) bumps the row's revision on
-- every push; subscribers get the UPDATE.
--
-- Only the small metadata row is published — the state bundle stays in the private
-- `sync` Storage bucket and is pulled over HTTPS by the client as before. RLS still
-- governs delivery: the owner-only SELECT policy (0004) means Realtime only pushes a
-- user their OWN sync row, and the client additionally filters user_id=eq.<uid>.
-- Default replica identity (primary key = user_id) is enough: the client only reads
-- the changed row's new columns and filters on the always-present user_id.
--
-- Guarded so a bare (non-Supabase) Postgres without the supabase_realtime publication
-- doesn't error (mirrors 0019_bot_runs_realtime).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_sync'
  ) then
    alter publication supabase_realtime add table public.user_sync;
  end if;
end $$;
