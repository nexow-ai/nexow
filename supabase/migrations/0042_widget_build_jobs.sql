-- Durable background widget builds (platform mode).
--
-- A chat build turn used to live and die with the browser connection: the Nitro
-- proxy aborted the Anthropic call the moment the stream's consumer went away, so
-- closing the tab (or the laptop) mid-build silently lost the widget. This table
-- makes each platform-mode build turn a JOB:
--
--   * /api/widgets/generate records the job ('running') before streaming. When the
--     stream completes attached, the client commits the result as before and the
--     job is marked 'done' — the live UX is unchanged.
--   * If the client disconnects mid-run, the route REQUEUES the job instead of
--     dropping the work. The widgets:build sweep (every-minute cron, same trigger
--     as bots:tick) claims it, re-runs the full agentic turn detached, and persists
--     the result server-side into user_docs — replication then delivers the built
--     widget to every signed-in device.
--
-- payload carries the complete request (messages, docIndex, toggles, model, label)
-- so a detached re-run needs nothing from the client. lease_until is the sweep's
-- claim: an expired 'running' job is one whose worker died and is claimable again.
--
-- All writes are service-role (the route + the sweep). The owner only ever READS —
-- the SELECT policy also scopes realtime delivery (0035/0019 precedent), which is
-- how open devices learn a background build's status live.

create table if not exists public.widget_build_jobs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users on delete cascade,
  widget_id   text not null,
  status      text not null default 'running'
    check (status in ('queued', 'running', 'done', 'error')),
  -- Full chat request: messages, docIndex, fast/deep/webSearch, model, label.
  payload     jsonb not null,
  -- Coarse live phase (thinking / reading-docs / writing) for cross-device progress.
  phase       text,
  error       text,
  attempts    int  not null default 0,
  -- Claimed-until. A 'running' job past its lease is presumed dead and re-claimable.
  lease_until timestamptz,
  -- The version id the finished build produced (server-persisted runs).
  version_id  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- The sweep's scan: due work is 'queued', or 'running' with an expired lease.
create index if not exists widget_build_jobs_due_idx
  on public.widget_build_jobs (status, lease_until);

-- The client's per-account view (active jobs on boot, newest first).
create index if not exists widget_build_jobs_user_idx
  on public.widget_build_jobs (user_id, created_at desc);

alter table public.widget_build_jobs enable row level security;

-- Owner READ only; every mutation happens through service-role server code. The
-- SELECT policy is also what scopes realtime delivery to the owner.
drop policy if exists "Users read their own build jobs" on public.widget_build_jobs;
create policy "Users read their own build jobs"
  on public.widget_build_jobs for select
  using ((select auth.uid()) = user_id);

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select on table public.widget_build_jobs to authenticated;
grant select, insert, update, delete on table public.widget_build_jobs to service_role;

-- Server-clock updated_at on every write (reuses the user_docs touch function —
-- it just stamps now() and carries no table-specific logic).
drop trigger if exists widget_build_jobs_touch on public.widget_build_jobs;
create trigger widget_build_jobs_touch
  before insert or update on public.widget_build_jobs
  for each row execute function public.user_docs_touch();

-- Realtime: job status transitions stream to the owner's devices. Guarded add
-- (0019/0035 precedent — a bare `alter publication` errors on re-run).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'widget_build_jobs'
  ) then
    alter publication supabase_realtime add table public.widget_build_jobs;
  end if;
end $$;

-- Privacy-mode activation must clear queued build payloads too (they embed the
-- user's conversation + venue briefs). Extends 0039's wipe in place.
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
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
