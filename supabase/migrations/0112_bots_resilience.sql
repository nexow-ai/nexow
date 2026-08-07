-- Bots: execution resilience.
--
-- The bots sweep (server/tasks/bots/tick.ts) was the oldest of the three cron
-- sweeps and the only one that ran WITHOUT a claim: it selected every due bot and
-- ran it. On Cloudflare that is not hypothetical — a sweep whose fetches straddle
-- the minute boundary is still running when the next cron trigger fires, and both
-- invocations see the same rows as due (next_run_at only advances when a run
-- FINISHES). The bot then ran twice: two webhook POSTs, two rows in the user's own
-- table, two push notifications, and a processor state advanced twice from the
-- same input.
--
-- These columns bring `bots` up to the discipline `agent_deployments` (0069) and
-- `widget_build_jobs` already use, and add the two things a scheduler needs to be
-- kind to its user rather than merely correct:
--
--   * lease_until / attempts       — the claim: one runner per bot, and a bounded
--                                    number of tries when a claim keeps dying.
--   * consecutive_failures         — the failure STREAK, which drives exponential
--                                    backoff so a bot pointed at a dead endpoint
--                                    stops hammering it every minute.
--   * pause_reason / paused_at     — why a disabled bot is disabled, so the panel
--                                    can say "auto-paused after 10 failed runs"
--                                    instead of silently showing a switch that is
--                                    off, and offer Resume.
--   * last_ok_at                   — when it last actually worked. "Failing since"
--                                    is the number a user wants; last_run_at can't
--                                    give it.
--
-- Additive + idempotent: safe to re-run, and every column has a default so the
-- executor and the existing UI keep working against a database that has not been
-- migrated yet.

alter table public.bots
  add column if not exists lease_until          timestamptz,
  add column if not exists attempts             int not null default 0,
  add column if not exists consecutive_failures int not null default 0,
  add column if not exists pause_reason         text,
  add column if not exists paused_at            timestamptz,
  add column if not exists last_ok_at           timestamptz;

-- 'user'    — the owner flipped the switch (or never enabled it).
-- 'failing' — auto-paused by the executor after a run of consecutive failures.
-- 'privacy' — stashed when the account switched to privacy mode (parity with
--             agent_deployments; the bots side may not use it yet).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bots_pause_reason_chk') then
    alter table public.bots
      add constraint bots_pause_reason_chk
      check (pause_reason is null or pause_reason in ('user', 'failing', 'privacy'));
  end if;
end $$;

-- The sweep's hot query is now "enabled AND due AND (unleased OR lease expired)".
-- The pre-existing partial index on (next_run_at) where enabled still serves the
-- due-ness scan; lease filtering happens on the small result set.
create index if not exists bots_due_idx
  on public.bots (next_run_at)
  where enabled;

-- Mission Control's "what is broken" query: the failing bots of one account.
create index if not exists bots_user_failing_idx
  on public.bots (user_id)
  where consecutive_failures > 0;

-- ── run history retention ────────────────────────────────────────────────────
-- bot_runs grows at (bots × runs/day) forever — 50 bots at 15m is ~4,800 rows a
-- day — and nothing ever deleted from it. The sweep now prunes both tables, which
-- needs these indexes to stay cheap (the existing ones lead with bot_id/user_id,
-- so a bare age predicate seq-scans).
create index if not exists bot_runs_started_idx
  on public.bot_runs (started_at);

create index if not exists bot_signals_created_idx
  on public.bot_signals (created_at);
