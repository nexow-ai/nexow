-- Moodboards: make DELETEs deliverable, so the live client 0070 promised can exist.
--
-- 0070 added profile_boards + profile_board_items to the supabase_realtime
-- publication and said so in its own comment: "live boards are a migration-free
-- follow-up; the client does not subscribe yet". This is the piece that follow-up
-- still needed.
--
-- postgres_changes sends only the REPLICA IDENTITY columns for a DELETE — the primary
-- key by default. That is not enough to evaluate the subscription's
-- `profile_id=eq.<uid>` filter, nor the items' SELECT policy (an EXISTS against the
-- owning board, which needs board_id), so a board or item deleted on one device would
-- never disappear on another: INSERTs and UPDATEs would stream while removals leaked
-- into a permanently stale list. FULL puts the whole old row in the WAL record, which
-- makes the filter AND the RLS check evaluable — deliveries stay owner-scoped.
--
-- The WAL cost is proportional to writes, and boards are a scrapbook, not a hot table:
-- items are added/removed by hand, and `artifact` is capped at 200 KB by a check
-- constraint. Nothing here runs on a schedule.
alter table public.profile_boards replica identity full;
alter table public.profile_board_items replica identity full;
