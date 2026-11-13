-- Browser calls of a Copilot server run: the app tools Kwami / the Copilot use to
-- operate the app (open a panel, switch screens, send a DM, look at a widget…).
--
-- A platform-mode Copilot turn runs on the server (copilot_runs), but these tools need
-- the live app window. The run asks through a progress patch on the tool step (it
-- reaches the attached tab as a frame and every device through the run's checkpoint);
-- the tab that sent the turn carries the call out with its own executor and answers
-- here. The runner polls its own run's open calls (one query per run, not per call).
--
-- Rows double as the resume ledger: a run that lost its connection mid-round resumes
-- with NEW tool_use ids, so a call that already had its effect (a DM went out) is
-- matched by (name, input_hash) among this run's answered rows instead of running twice.
--
-- Service role only. The claim/answer routes check the run is the caller's
-- (requestUserId, so connected-app tokens are refused) before writing; the browser
-- learns of calls from the run row it can already read, so `authenticated` needs no
-- access at all.

create table if not exists public.copilot_run_calls (
  run_id       uuid not null references public.copilot_runs on delete cascade,
  call_id      text not null check (char_length(call_id) between 1 and 200),
  user_id      uuid not null references auth.users on delete cascade,
  name         text not null check (char_length(name) between 1 and 80),
  input_hash   text not null check (char_length(input_hash) between 1 and 64),
  asked_at     timestamptz not null default now(),
  -- Phase 1 for consequential calls: the tab got the user's yes and is about to act.
  -- The server only lets one claim through, and only while it is still waiting.
  claimed_at   timestamptz,
  -- { content, isError?, images? } — images are cleared once the runner has read them.
  result       jsonb,
  answered_at  timestamptz,
  primary key (run_id, call_id),
  constraint copilot_run_calls_result_size check (result is null or octet_length(result::text) <= 3000000)
);

create index if not exists copilot_run_calls_ledger_idx
  on public.copilot_run_calls (run_id, name, input_hash)
  where answered_at is not null;

-- Old rows are swept (a run lasts minutes; a day is generous).
create index if not exists copilot_run_calls_asked_idx
  on public.copilot_run_calls (asked_at);

alter table public.copilot_run_calls enable row level security;

revoke all on table public.copilot_run_calls from anon, authenticated;
grant select, insert, update, delete on table public.copilot_run_calls to service_role;

-- "Undo that" for a server run: the layout as it was before the run's first layout
-- write, and the revision its last write produced. revert_last_change restores the
-- snapshot only while the layout is still at that revision (nothing changed since).
alter table public.copilot_runs
  add column if not exists layout_before jsonb,
  add column if not exists layout_after_rev bigint;
