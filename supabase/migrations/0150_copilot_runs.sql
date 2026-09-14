-- Durable Copilot runs (platform mode).
--
-- A Copilot turn used to live and die with the browser tab: the agent loop ran in
-- the page, the server only relayed each Anthropic round, so closing the phone
-- mid-answer killed the turn — and another device reloading the same conversation
-- saw a bubble stuck at 'running', declared it interrupted and overwrote the row.
--
-- This table makes each platform-mode turn a RUN the server owns:
--
--   * /api/copilot/run records the row ('running', route-held lease) before the
--     model is called and executes the WHOLE turn server-side — tool loop included —
--     streaming the same step events to the attached browser it painted before.
--   * progress is the run's checkpoint: the timeline so far plus the loop's own
--     Anthropic transcript at the last completed round. Other devices paint it live
--     (owner realtime); a rescuing worker RESUMES from it instead of starting over.
--   * If the browser disconnects, the route requeues the row and the copilot:run
--     sweep (every-minute cron, the widgets:build / agents:tick trigger) claims it
--     and finishes the turn detached. The settled assistant message is written into
--     the replicated conversation doc ('copilot' collection, user_docs) — so every
--     device simply sees the finished chat.
--   * pending_confirm carries a trade the model wants to place; ANY open device can
--     answer it, the run polls the row for the decision.
--
-- All writes are service-role (route + sweep + the cancel/confirm routes). The owner
-- only READS — the SELECT policy also scopes realtime delivery (0042 precedent).

create table if not exists public.copilot_runs (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users on delete cascade,
  -- The 'copilot' doc id this turn belongs to, and the assistant message id inside it.
  conversation_id  text not null,
  turn_id          text not null,
  status           text not null default 'running'
    check (status in ('queued', 'running', 'done', 'error', 'cancelled')),
  -- Full request: model, reasoning dial, tool scope, Anthropic history, user turn.
  payload          jsonb not null,
  -- Checkpoint: events so far, usage, transcript at the last round boundary.
  progress         jsonb,
  -- A place_order/close_position awaiting a human decision (see copilotRun.ts).
  pending_confirm  jsonb,
  error            text,
  attempts         int  not null default 0,
  -- Claimed-until. A 'running' row past its lease is presumed dead and re-claimable.
  lease_until      timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- One run per assistant turn: a retried POST for the same turn must not fork it.
create unique index if not exists copilot_runs_turn_idx
  on public.copilot_runs (user_id, turn_id);

-- The sweep's scan: due work is 'queued', or 'running' with an expired lease.
create index if not exists copilot_runs_due_idx
  on public.copilot_runs (status, lease_until);

-- The client's per-account view (active runs on boot, newest first).
create index if not exists copilot_runs_user_idx
  on public.copilot_runs (user_id, updated_at desc);

alter table public.copilot_runs enable row level security;

drop policy if exists "Users read their own copilot runs" on public.copilot_runs;
create policy "Users read their own copilot runs"
  on public.copilot_runs for select
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select on table public.copilot_runs to authenticated;
grant select, insert, update, delete on table public.copilot_runs to service_role;

-- Server-clock updated_at on every write (the user_docs touch function just stamps
-- now() and carries no table-specific logic).
drop trigger if exists copilot_runs_touch on public.copilot_runs;
create trigger copilot_runs_touch
  before insert or update on public.copilot_runs
  for each row execute function public.user_docs_touch();

-- Realtime: run transitions + checkpoints stream to the owner's devices. Guarded
-- add (0019/0035/0042 precedent — a bare `alter publication` errors on re-run).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'copilot_runs'
  ) then
    alter publication supabase_realtime add table public.copilot_runs;
  end if;
end $$;

-- Privacy-mode activation must clear run payloads too (they embed the conversation).
-- Extends 0069's wipe in place.
create or replace function public.user_docs_wipe()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  delete from public.user_docs where user_id = v_uid;
  delete from public.user_secrets where user_id = v_uid;
  delete from public.widget_build_jobs where user_id = v_uid;
  delete from public.copilot_runs where user_id = v_uid;
  delete from public.agent_deployments where user_id = v_uid;
  delete from public.agent_runs where user_id = v_uid;
  delete from public.agent_signals where user_id = v_uid;
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
