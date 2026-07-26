-- Cancellable, idempotent widget build jobs.
--
-- TWO BUGS THIS FIXES, both of which charged the user for work they did not want.
--
-- 1. PRESSING STOP RE-RAN AND RE-CHARGED THE BUILD.
--    A user cancel goes abort() → fetch aborted → the response body is cancelled → the
--    route's ReadableStream.cancel() handler. That handler cannot tell an intentional
--    Stop from a dead connection, and it unconditionally requeued the job. So the sweep
--    re-ran the whole turn within ~60s and persisted a version + assistant message —
--    while the client had already REMOVED both messages from the stored thread (a cancel
--    is not an error). The cancelled turn reappeared, with a build, and the credit gate
--    was paid twice. `cancelled` is a terminal status the sweep never claims, and the
--    client sets it explicitly before aborting.
--
-- 2. A RESCUE OF A RUN THAT ACTUALLY SUCCEEDED APPENDED A DUPLICATE VERSION.
--    persistBuildResult de-duplicated only the USER turn; it always appended a fresh
--    assistant message and, with code present, always appended a fresh version. If the
--    attached run completed but markJobDone failed (its error was only logged) or cancel()
--    never fired (silent TCP death, device sleep), the row stayed 'running' with a 180s
--    lease, the sweep claimed it after expiry and re-ran everything — a second identical
--    version, a second reply, and a second charge. `turn_id` is a client-generated
--    idempotency key for the turn: the persist path can now ask "has this turn already
--    been recorded?" instead of guessing from the thread's shape.
--
-- 3. The attached path also marked the job 'done' BEFORE the client had persisted
--    anything, leaving a 1–3s window in which a completed build existed nowhere durable
--    and the sweep would not rescue it (it only scans queued / expired-running). The
--    client now ACKS after committing, so 'done' means "someone has it", not "the bytes
--    left the Worker".

alter table public.widget_build_jobs
  add column if not exists turn_id text,
  -- Set when the user (or the client) cancelled this turn on purpose.
  add column if not exists cancelled_at timestamptz;

comment on column public.widget_build_jobs.turn_id is
  'Client-generated idempotency key for the chat turn. Lets the persist path recognize a turn it has already recorded, so a lease-expiry rescue of a run that actually succeeded cannot append a duplicate version or charge twice.';
comment on column public.widget_build_jobs.cancelled_at is
  'When the turn was cancelled on purpose (Stop). Distinguishes an intentional cancel from a dead connection, which are the same event as far as the stream is concerned.';

-- 'cancelled' is terminal and is never claimed by the sweep.
alter table public.widget_build_jobs
  drop constraint if exists widget_build_jobs_status_check;
alter table public.widget_build_jobs
  add constraint widget_build_jobs_status_check
  check (status in ('queued', 'running', 'done', 'error', 'cancelled'));

-- One live job per (user, turn): makes the idempotency key enforceable rather than
-- advisory, so two racing writers cannot both create a job for the same turn.
create unique index if not exists widget_build_jobs_turn_idx
  on public.widget_build_jobs (user_id, turn_id)
  where turn_id is not null;

/**
 * Mark a turn cancelled, by turn id, for the calling user.
 *
 * security definer because every other mutation on this table is service-role and the
 * owner has SELECT only — but the CLIENT is the one that knows a Stop happened, and it
 * must not need a service-role key to say so. The `user_id = auth.uid()` filter is the
 * authorization: a caller can only ever cancel their own turn.
 *
 * Only a non-terminal job is touched, so acking a finished build cannot un-finish it.
 */
create or replace function public.cancel_widget_build(p_turn_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_hit boolean;
begin
  if v_uid is null or p_turn_id is null or p_turn_id = '' then
    return false;
  end if;
  update public.widget_build_jobs
     set status = 'cancelled',
         cancelled_at = now(),
         lease_until = null,
         updated_at = now()
   where user_id = v_uid
     and turn_id = p_turn_id
     and status in ('queued', 'running');
  v_hit := found;
  return v_hit;
end $$;

revoke all on function public.cancel_widget_build(text) from public;
grant execute on function public.cancel_widget_build(text) to authenticated;

/**
 * The client acknowledging that it has DURABLY persisted a turn's result.
 *
 * Completes the two-phase handoff: the route no longer marks a job 'done' when the stream
 * closes (at that moment the result exists only in the browser, behind the outbox debounce,
 * and the sweep would never rescue a 'done' job). Only a client that has actually committed
 * the version and chat turn can honestly move the job to 'done'.
 *
 * If this is never called the lease simply expires and the sweep re-runs the turn — safe,
 * because persistBuildResult is idempotent on turn_id.
 */
create or replace function public.ack_widget_build(
  p_turn_id    text,
  p_version_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_hit boolean;
begin
  if v_uid is null or p_turn_id is null or p_turn_id = '' then
    return false;
  end if;
  update public.widget_build_jobs
     set status = 'done',
         phase = 'done',
         error = null,
         lease_until = null,
         version_id = coalesce(p_version_id, version_id),
         updated_at = now()
   where user_id = v_uid
     and turn_id = p_turn_id
     -- Only a live job: acking must not revive a cancelled or errored turn.
     and status in ('queued', 'running');
  v_hit := found;
  return v_hit;
end $$;

revoke all on function public.ack_widget_build(text, text) from public;
grant execute on function public.ack_widget_build(text, text) to authenticated;
