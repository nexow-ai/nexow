-- Agents go live: deployed cloud runtime + run history + signals.
--
-- Three tables:
--
--   * agent_deployments — one row per DEPLOYED agent (PK = the agent's user_docs
--     doc id). Holds the validated deploy SNAPSHOT: the builder doc keeps evolving
--     in user_docs, but deployed behavior only changes on an explicit re-deploy.
--     Swept by the agents:tick cron with the widget_build_jobs discipline
--     (optimistic claim + lease + heartbeat) — NOT the bots bare-next_run_at model,
--     because an agent run is a minutes-long PAID LLM loop and a double-claim is a
--     double charge.
--
--   * agent_runs — append-only run history for the panel's Runs timeline. The
--     server (sweep) writes kind 'scheduled'/'manual'; the browser Test tab records
--     its own compact kind='test' rows, which is why this table has a narrowly
--     scoped owner INSERT policy (first client-writable telemetry table: insert
--     only, CHECK kind='test', no update/delete — server-authored rows stay
--     trustworthy).
--
--   * agent_signals — the agents twin of bot_signals (whose bot_id FK to bots(id)
--     blocks reuse; agents live in user_docs so agent_id here is deliberately
--     FK-less). Deployed runs insert via service role; interactive emit_signal
--     inserts via the owner policy so delivery is ONE pipeline — Realtime fans the
--     row out to every device including the emitting one.

-- ── agent_deployments ────────────────────────────────────────────────────────

create table if not exists public.agent_deployments (
  id               uuid primary key,
  user_id          uuid not null references auth.users on delete cascade,
  -- The validated AgentDeploySpec (validateAgentDeploySpec re-runs before every
  -- execution — a stored row is still untrusted input to the runner).
  snapshot         jsonb not null,
  enabled          boolean not null default true,
  -- Why a disabled deployment is disabled: 'user' (paused), 'credits' (auto-paused
  -- on 402 — resumable after top-up), 'privacy' (stashed by privacy mode).
  pause_reason     text
    check (pause_reason is null or pause_reason in ('user', 'credits', 'privacy')),
  -- Null for manual-cadence deployments (run-now only).
  next_run_at      timestamptz,
  -- Claimed-until. An enabled row past its lease is presumed dead and re-claimable.
  lease_until      timestamptz,
  attempts         int not null default 0,
  -- Run-now marker: consumed by the runner so the run records kind 'manual'.
  manual_requested boolean not null default false,
  last_run_at      timestamptz,
  last_status      text
    check (last_status is null or last_status in ('ok', 'error', 'skipped')),
  last_error       text,
  -- When the snapshot was last PUSHED (deploy/re-deploy). updated_at can't serve
  -- this — the touch trigger stamps it on every sweep write (lease, settle).
  deployed_at      timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- The sweep's due-scan (enabled rows ordered by next_run_at).
create index if not exists agent_deployments_due_idx
  on public.agent_deployments (next_run_at)
  where enabled;

create index if not exists agent_deployments_user_idx
  on public.agent_deployments (user_id);

alter table public.agent_deployments enable row level security;

-- Owner READ only; every mutation happens through service-role server code (the
-- deploy/deployment routes + the sweep). The SELECT policy also scopes realtime.
drop policy if exists "Users read their own agent deployments" on public.agent_deployments;
create policy "Users read their own agent deployments"
  on public.agent_deployments for select
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select on table public.agent_deployments to authenticated;
grant select, insert, update, delete on table public.agent_deployments to service_role;

drop trigger if exists agent_deployments_touch on public.agent_deployments;
create trigger agent_deployments_touch
  before insert or update on public.agent_deployments
  for each row execute function public.user_docs_touch();

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'agent_deployments'
  ) then
    alter publication supabase_realtime add table public.agent_deployments;
  end if;
end $$;

-- ── agent_runs ───────────────────────────────────────────────────────────────

create table if not exists public.agent_runs (
  id          uuid primary key default gen_random_uuid(),
  agent_id    uuid not null,
  user_id     uuid not null references auth.users on delete cascade,
  kind        text not null default 'scheduled'
    check (kind in ('scheduled', 'manual', 'test')),
  status      text not null default 'ok'
    check (status in ('ok', 'error', 'skipped')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms integer,
  model       text,
  -- The final report text, capped client/server-side.
  summary     text,
  -- Capped step timeline (tool calls, searches) for the expandable run card.
  events      jsonb not null default '[]'::jsonb,
  usage       jsonb,
  error       text
);

create index if not exists agent_runs_agent_idx
  on public.agent_runs (agent_id, started_at desc);

create index if not exists agent_runs_user_idx
  on public.agent_runs (user_id, started_at desc);

alter table public.agent_runs enable row level security;

drop policy if exists "Users read their own agent runs" on public.agent_runs;
create policy "Users read their own agent runs"
  on public.agent_runs for select
  using ((select auth.uid()) = user_id);

-- The Test tab records its own compact run rows — insert-only, and ONLY kind
-- 'test', so client writes can never impersonate a scheduled run.
drop policy if exists "Users insert their own test runs" on public.agent_runs;
create policy "Users insert their own test runs"
  on public.agent_runs for insert
  with check ((select auth.uid()) = user_id and kind = 'test');

grant select, insert on table public.agent_runs to authenticated;
grant select, insert, update, delete on table public.agent_runs to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'agent_runs'
  ) then
    alter publication supabase_realtime add table public.agent_runs;
  end if;
end $$;

-- ── agent_signals ────────────────────────────────────────────────────────────

create table if not exists public.agent_signals (
  id         uuid primary key default gen_random_uuid(),
  -- No FK: agents are user_docs entities, not rows in a table.
  agent_id   uuid not null,
  user_id    uuid not null references auth.users on delete cascade,
  topic      text not null,
  payload    jsonb not null default '{}'::jsonb,
  delivery   text not null default 'notify'
    check (delivery in ('notify', 'bus')),
  created_at timestamptz not null default now()
);

create index if not exists agent_signals_user_idx
  on public.agent_signals (user_id, created_at desc);

alter table public.agent_signals enable row level security;

drop policy if exists "Users read their own agent signals" on public.agent_signals;
create policy "Users read their own agent signals"
  on public.agent_signals for select
  using ((select auth.uid()) = user_id);

-- Interactive emit_signal inserts directly (one delivery pipeline — Realtime fans
-- out to every device, including the one that emitted).
drop policy if exists "Users insert their own agent signals" on public.agent_signals;
create policy "Users insert their own agent signals"
  on public.agent_signals for insert
  with check ((select auth.uid()) = user_id);

grant select, insert on table public.agent_signals to authenticated;
grant select, insert, update, delete on table public.agent_signals to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'agent_signals'
  ) then
    alter publication supabase_realtime add table public.agent_signals;
  end if;
end $$;

-- ── privacy-mode wipe ────────────────────────────────────────────────────────

-- Privacy-mode activation must clear the agents runtime too: deployment snapshots
-- embed instructions, runs embed transcripts, signals embed findings. Extends
-- 0042's wipe in place (the stash step reads what it needs BEFORE this runs).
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
