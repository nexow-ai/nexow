-- A rate-limit counter that survives having more than one server.
--
-- The limiter in server/utils/rateLimit.ts is a Map in one process. That is the
-- right shape for the coarse per-IP budget on the Nitro guard — it runs on every
-- guarded POST and must not cost a round trip — but it is the wrong shape for the
-- budgets that exist to stop *guessing at one account*: recovery codes, and
-- anything like them added later. A per-process budget multiplies by the number of
-- instances, so the moment the deployment scales out, "10 attempts an hour" quietly
-- becomes "10 per instance per hour" and the number written in the docs stops being
-- true. Nobody notices, because nothing fails.
--
-- One table, one function, and the atomicity lives in Postgres. The counter is a
-- fixed window rather than a sliding one for the same reason the in-memory version
-- is: a fixed window is one row and one statement, and the difference at these
-- limits is a burst of at most `limit` extra attempts across a window boundary —
-- irrelevant against 50 bits of entropy, and not worth a sorted set for.
--
-- Deliberately NOT a Supabase-flavoured table: no user_id, no RLS policies, no
-- realtime. The bucket key is opaque (`mfa-recover:<uuid>`), rows are ephemeral,
-- and nothing but service-role server code may touch it — which RLS with zero
-- policies already guarantees.

create table if not exists public.rate_limit_counters (
  -- Opaque, caller-namespaced: '<scope>:<subject>'. Not a foreign key on purpose —
  -- a counter that cascades away with the row it is protecting would reset the
  -- budget at exactly the moment an attacker deleted something.
  bucket    text primary key,
  count     integer not null default 0,
  -- Epoch of the current window's end. A row whose reset_at has passed is
  -- indistinguishable from a row that never existed.
  reset_at  timestamptz not null
);

alter table public.rate_limit_counters enable row level security;
-- No policies, by design: service_role bypasses RLS and is the only thing that
-- should ever see this table. Any future client-side read is a bug, not a feature.

-- Sweep index. Expired rows are harmless but unbounded across many distinct
-- subjects, so `delete from rate_limit_counters where reset_at < now()` needs to be
-- cheap.
create index if not exists rate_limit_counters_reset_idx
  on public.rate_limit_counters (reset_at);

-- ── the one atomic operation ────────────────────────────────────────────────
--
-- Count one attempt and answer whether it was inside the budget. The whole
-- decision is a single INSERT ... ON CONFLICT so two instances racing on the same
-- bucket cannot both read "9" and both write "10".
--
-- Counting continues past the limit (capped at limit + 1 so a sustained flood
-- cannot overflow the integer or make the row grow): an attempt that was refused
-- is still an attempt, and stopping the count would let a caller keep the window
-- pinned at exactly the limit forever.

create or replace function public.hit_rate_limit(
  p_bucket    text,
  p_limit     integer,
  p_window_ms integer
)
returns table (allowed boolean, remaining integer, reset_at timestamptz)
language plpgsql
as $$
declare
  v_now    timestamptz := now();
  v_window interval    := make_interval(secs => p_window_ms / 1000.0);
  v_count  integer;
  v_reset  timestamptz;
begin
  insert into public.rate_limit_counters as c (bucket, count, reset_at)
  values (p_bucket, 1, v_now + v_window)
  on conflict (bucket) do update
    set count = case
          when c.reset_at <= v_now then 1
          else least(c.count + 1, p_limit + 1)
        end,
        reset_at = case
          when c.reset_at <= v_now then v_now + v_window
          else c.reset_at
        end
  returning c.count, c.reset_at into v_count, v_reset;

  return query select v_count <= p_limit, greatest(p_limit - v_count, 0), v_reset;
end;
$$;

revoke all on function public.hit_rate_limit(text, integer, integer) from public;
revoke all on function public.hit_rate_limit(text, integer, integer) from anon, authenticated;
grant execute on function public.hit_rate_limit(text, integer, integer) to service_role;

-- Housekeeping. Called opportunistically by the server rather than scheduled: the
-- table is tiny, and a sweep that only runs when something is already writing to it
-- cannot become a cron job nobody remembers to deploy.
create or replace function public.prune_rate_limits()
returns integer
language plpgsql
as $$
declare
  v_deleted integer;
begin
  delete from public.rate_limit_counters where reset_at < now() - interval '1 hour';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.prune_rate_limits() from public;
revoke all on function public.prune_rate_limits() from anon, authenticated;
grant execute on function public.prune_rate_limits() to service_role;
