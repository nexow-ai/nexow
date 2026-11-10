-- Per-lane Stop for crews: a Copilot run_agents lane, or a widget-builder agent lane.
--
-- A crew's lanes run inside ONE durable run (a copilot_runs row, or a widget_build_jobs
-- row) on whatever Worker holds its lease. The owner's Stop lands on a different
-- isolate, so it needs a durable signal: a row here. The runner polls its own run's
-- rows (one query per run every couple of seconds, not per lane) and aborts the
-- matching lanes; the rest of the crew carries on.
--
-- Service role only. The stop route writes through it after checking the run is the
-- caller's (requestUserId, so connected-app tokens are refused); the board learns a
-- lane stopped from the run's own events, so `authenticated` needs no access at all.

create table if not exists public.crew_lane_stops (
  run_kind    text not null check (run_kind in ('copilot', 'build')),
  run_id      uuid not null,
  lane_id     text not null check (char_length(lane_id) between 1 and 200),
  user_id     uuid not null references auth.users on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (run_kind, run_id, lane_id)
);

-- Old stops are swept (a run lasts minutes; a day is generous).
create index if not exists crew_lane_stops_created_idx
  on public.crew_lane_stops (created_at);

alter table public.crew_lane_stops enable row level security;

revoke all on table public.crew_lane_stops from anon, authenticated;
grant select, insert, delete on table public.crew_lane_stops to service_role;
