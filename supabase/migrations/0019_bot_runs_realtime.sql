-- Bot runs → Realtime + a fleet-wide read index, for the Bots "Mission Control"
-- cockpit. The run history (public.bot_runs, migration 0008) is already captured
-- server-side but was never surfaced on the client. Mission Control reads it two
-- ways, both of which this migration enables:
--
--   1. Live: subscribe to INSERTs so a fresh run streams into the timeline the
--      moment it lands — mirroring how public.bot_signals is published (0008).
--      RLS still governs visibility (the owner-only SELECT policy + the
--      authenticated grant already exist), so a client only ever sees its own runs.
--   2. Fleet queries: the stat bar + timeline select by (user_id, started_at),
--      but the only existing index is bot_runs_bot_idx (bot_id, started_at) — no
--      support for the fleet-wide scan. Add a matching (user_id, started_at) index.

-- Publish bot_runs for Realtime postgres_changes. Guarded so a bare (non-Supabase)
-- Postgres without the supabase_realtime publication doesn't error.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'bot_runs'
  ) then
    alter publication supabase_realtime add table public.bot_runs;
  end if;
end $$;

-- The fleet-wide hot path: a user's recent runs across all their bots.
create index if not exists bot_runs_user_idx
  on public.bot_runs (user_id, started_at desc);
