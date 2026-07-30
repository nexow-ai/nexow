-- Bots → Realtime. The one table in the Bots feature that was never published.
--
-- `bot_signals` (0008) and `bot_runs` (0019) stream live, so the inbox and Mission
-- Control update the moment a run lands — but `public.bots` itself, the fleet the
-- panel actually renders, was a snapshot taken when the panel last opened. Two
-- writers make that wrong on every device:
--
--   1. The account's OTHER devices. Create / rename / re-schedule / enable / delete
--      on the laptop and the phone kept showing the old fleet — including a paused
--      bot rendered as running — until the panel was closed and reopened.
--   2. The executor, which owns state/last_run_at/last_status/last_error/next_run_at
--      (service role, RLS-bypassing). Those columns are server-authoritative by
--      design, so THIS device could not see its own bot's run bookkeeping advance
--      either; `runNow()` had to re-`load()` by hand to show a result.
--
-- RLS still governs delivery (the owner-only SELECT policy from 0008 scopes realtime
-- exactly as it scopes PostgREST), so a client only ever sees its own bots.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'bots'
  ) then
    alter publication supabase_realtime add table public.bots;
  end if;
end $$;

-- DELETE events carry only the REPLICA IDENTITY columns — by default the primary
-- key alone. That is not enough to evaluate either the subscription's
-- `user_id=eq.<uid>` filter or the RLS policy, so a deleted bot would simply never
-- reach the owner's other devices (the community feed works around this by
-- subscribing to DELETEs unfiltered, which is fine for PUBLIC posts and wrong here:
-- it would fan every user's deletions out to every subscriber). FULL puts user_id in
-- the old record, so the delete is delivered to its owner and to nobody else.
--
-- `bots` is a small, low-churn table (one row per bot; the executor updates it once
-- per schedule tick), so the extra WAL volume is immaterial.
alter table public.bots replica identity full;
