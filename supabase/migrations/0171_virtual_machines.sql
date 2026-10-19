-- Virtual machines ("Insert PC"): cloud VMs rendered as PC widgets, metered by time.
--
-- A PC widget is an ordinary widget whose code is one `ctx.embed.pc({ vmId })` call; the
-- host streams the VM desktop over noVNC. The machine itself is a server-owned resource
-- tracked here, provisioned through a pluggable VmProvider (Hetzner for Ubuntu/Kali,
-- Vultr for Windows). This migration adds:
--
--   1. public.virtual_machines — one row per PC, keyed (user_id, vm_key). Shape, RLS and
--      Realtime mirror widget_app_deployments (0166): owner-read only, all writes ride
--      the Nitro host on the service role, rows go to 'removed' instead of being deleted.
--   2. vm_terms_* on credit_accounts + accept_vm_terms() — the acceptable-use gate the
--      launch route checks (a plain checkbox, unlike the Phantom-signed marketplace terms).
--   3. debit_credits() — a DIRECT charge primitive the ledger lacked. The reserve→settle
--      hold lifecycle (0018) is sized for one short AI call; an open-ended running VM is
--      metered minute-by-minute by a cron, so it needs an idempotent, all-or-what's-left
--      debit that can never drive the balance negative.
--   4. 'vm' added to the ai_usage_events.kind allow-list so a VM charge settles cleanly.
--
-- Money-critical SQL — validate on a throwaway local Postgres before the linked project
-- (house rule). Never apply here without the user.

-- ═══════════════════════════════════════ table ════════════════════════════════════════

create table if not exists public.virtual_machines (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users on delete cascade,
  -- The stable id stamped into the PC widget's code (app/utils/dashboard/pcWidget.ts).
  -- Survives a Library archive/restore round-trip the way widget_id does not, and is
  -- unique per copy so two PCs never share a machine.
  vm_key               text not null,
  os                   text not null check (os in ('windows', 'ubuntu', 'kali')),
  size                 text not null check (size in ('small', 'medium', 'large')),
  provider             text not null check (provider in ('hetzner', 'vultr')),
  region               text not null,
  status               text not null default 'provisioning'
    check (status in ('provisioning', 'running', 'stopping', 'off', 'starting',
                      'removing', 'removed', 'error')),
  -- How a stopped PC persists. 'hibernate' snapshots the disk and deletes the server
  -- (cheap storage while off, ~1-3 min resume); 'keep_alive' powers off but keeps the
  -- server (instant resume, bills ~full rate — every provider bills a powered-off
  -- server, so this is the costlier idle state offered for convenience).
  suspend_mode         text not null default 'hibernate'
    check (suspend_mode in ('hibernate', 'keep_alive')),
  -- Provider server/instance id (null once hibernated) and snapshot id (set once
  -- hibernated). The pair never both-null except transiently between states.
  server_id            text,
  snapshot_id          text,
  snapshot_size_gb     numeric,
  ipv4                 text,
  -- Compute+license rate snapshot at launch, in integer cents/hour. Drives the meter;
  -- a provider price change does not retroactively re-rate a running VM.
  price_cents_per_hour integer not null,
  -- Set while running; the meter bills wall time from here. last_metered_at is the last
  -- successfully-debited tick, so a missed cron minute is caught up, not lost.
  running_since        timestamptz,
  last_metered_at      timestamptz,
  -- Whole credits already charged for the CURRENT running session (reset to 0 on each
  -- start). The meter ceils the credit cost once over cumulative wall time and debits
  -- only the delta past this, so per-minute ceil never inflates a cheap hourly rate.
  session_charged      bigint not null default 0,
  -- Sweep/reconcile bookkeeping (copied from widget_app_deployments).
  lease_until          timestamptz,
  attempts             integer not null default 0,
  consecutive_failures integer not null default 0,
  last_error           text,
  pause_reason         text
    check (pause_reason is null or pause_reason in ('user', 'credits', 'abuse', 'failing')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint virtual_machines_user_vm_key unique (user_id, vm_key)
);

-- The sweep scans due rows by lease; the client lists a user's machines newest-first.
create index if not exists virtual_machines_sweep_idx
  on public.virtual_machines (status, lease_until);
create index if not exists virtual_machines_user_idx
  on public.virtual_machines (user_id, created_at desc);

drop trigger if exists virtual_machines_touch on public.virtual_machines;
create trigger virtual_machines_touch
  before insert or update on public.virtual_machines
  for each row execute function public.user_docs_touch();

-- ══════════════════════════════════ acceptable-use terms ══════════════════════════════
-- Stored on the per-user credit_accounts row (already owner-readable, server-written),
-- so the client can tell whether the gate is satisfied without a second table.

alter table public.credit_accounts
  add column if not exists vm_terms_version     integer,
  add column if not exists vm_terms_accepted_at timestamptz;

-- ═══════════════════════════════════════ RLS ══════════════════════════════════════════
-- Owner-read only. No client write policies exist, so RLS denies every client write; all
-- mutation is service_role from the Nitro VM routes/sweep.

alter table public.virtual_machines enable row level security;

drop policy if exists "Owners read their virtual machines" on public.virtual_machines;
create policy "Owners read their virtual machines"
  on public.virtual_machines for select
  using ((select auth.uid()) = user_id);

grant select on table public.virtual_machines to authenticated;
grant select, insert, update, delete on table public.virtual_machines to service_role;

-- ═══════════════════════════════════════ Realtime ═════════════════════════════════════
-- The owner-select policy above is the delivery boundary for INSERT/UPDATE. RLS is NOT
-- evaluated on DELETE (0127/0129), so a VM becomes 'removed' rather than being deleted
-- while anyone is subscribed, and replica identity stays DEFAULT: a residual hard delete
-- (account-deletion cascade) then exposes only the primary key, never a row body.

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'virtual_machines'
  ) then
    alter publication supabase_realtime add table public.virtual_machines;
  end if;
end $$;

alter table public.virtual_machines replica identity default;

-- ══════════════════════════════════════ functions ═════════════════════════════════════
-- SECURITY DEFINER + `set search_path = ''`, explicit p_user_id (eventless service-role
-- client, no auth.uid()). Locked to service_role via revoke/grant at the bottom.

-- accept_vm_terms: file the acceptable-use acceptance. No auth.uid() fallback — a null
-- p_user means the caller skipped the authenticated route, and there is no safe guess.
create or replace function public.accept_vm_terms(
  p_user    uuid,
  p_version integer
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if p_user is null then
    raise exception 'a signed-in account is required' using errcode = '42501';
  end if;
  insert into public.credit_accounts (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.credit_accounts
    set vm_terms_version = greatest(coalesce(p_version, 1), 1),
        vm_terms_accepted_at = now(),
        updated_at = now()
    where user_id = p_user;
  return found;
end;
$$;

-- debit_credits: charge credits directly, no hold. Idempotent on p_idempotency_key (the
-- meter passes one key per VM per minute-tick, so a cron retry never double-charges).
-- Charges least(amount, balance) — never negative; the caller reads the returned balance
-- to decide whether the next tick is still affordable and suspends the VM otherwise.
-- Burns lots in the same order as a settle, and writes an audit ledger row plus a usage
-- event (kind 'vm') so the charge shows up in the user's usage history.
create or replace function public.debit_credits(
  p_user_id        uuid,
  p_amount         bigint,
  p_kind           text,
  p_model          text,
  p_label          text,
  p_usage          jsonb,
  p_idempotency_key text
)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_bal    bigint;
  v_charge bigint;
  v_ledger uuid;
begin
  -- Replay → no-op, return current balance. The ledger key is UNIQUE, so this also
  -- closes the concurrent-double-fire race together with the account-row lock below.
  if exists (select 1 from public.credit_ledger where idempotency_key = p_idempotency_key) then
    select balance into v_bal from public.credit_accounts where user_id = p_user_id;
    return coalesce(v_bal, 0);
  end if;

  insert into public.credit_accounts (user_id) values (p_user_id) on conflict (user_id) do nothing;

  -- The lock: serialize this user's debits/reserves so the clamp below is exact.
  select balance into v_bal from public.credit_accounts where user_id = p_user_id for update;
  v_bal := coalesce(v_bal, 0);

  v_charge := least(greatest(coalesce(p_amount, 0), 0), v_bal);
  if v_charge <= 0 then
    return v_bal;   -- nothing to bill (balance already exhausted) — caller suspends
  end if;

  update public.credit_accounts
    set balance = balance - v_charge, updated_at = now()
    where user_id = p_user_id
    returning balance into v_bal;

  perform public._burn_lots(p_user_id, v_charge);

  insert into public.credit_ledger (user_id, type, amount, balance_after, usage, idempotency_key, meta)
    values (
      p_user_id, 'settle', -v_charge, v_bal, p_usage, p_idempotency_key,
      jsonb_build_object('kind', coalesce(p_kind, 'vm'), 'model', coalesce(p_model, 'vm'),
                         'label', left(coalesce(p_label, ''), 200))
    )
    returning id into v_ledger;

  insert into public.ai_usage_events (user_id, kind, mode, model, label, usage, credits, ledger_id)
    values (
      p_user_id, coalesce(p_kind, 'vm'), 'platform', coalesce(p_model, 'vm'),
      left(coalesce(p_label, ''), 200), coalesce(p_usage, '{}'::jsonb), v_charge, v_ledger
    );

  return v_bal;
end;
$$;

-- A VM minute settles as its own usage kind. Drop/recreate the whole list (house rule).
-- CROSS-BRANCH ORDER: on the shared dev DB this runs AFTER 0170_phones, which added
-- 'phone' by rewriting this same constraint. A drop/recreate keeps only what the LAST
-- migration lists, so this list must carry EVERY kind — the 0166 set, plus 'phone' from
-- 0170_phones, plus 'vm' — or phone settles would start failing the check. (Standalone on
-- feat/super-widget, 0170_phones isn't present yet; listing 'phone' there is harmless.)
alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;
alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm'));

-- ══════════════════════════════ function grants (service_role only) ════════════════════
-- VM billing and terms must only ever originate server-side. Never grant to authenticated.

revoke all on function public.accept_vm_terms(uuid, integer) from public;
revoke all on function public.accept_vm_terms(uuid, integer) from anon;
revoke all on function public.accept_vm_terms(uuid, integer) from authenticated;
grant execute on function public.accept_vm_terms(uuid, integer) to service_role;

revoke all on function public.debit_credits(uuid, bigint, text, text, text, jsonb, text) from public;
revoke all on function public.debit_credits(uuid, bigint, text, text, text, jsonb, text) from anon;
revoke all on function public.debit_credits(uuid, bigint, text, text, text, jsonb, text) from authenticated;
grant execute on function public.debit_credits(uuid, bigint, text, text, text, jsonb, text) to service_role;

notify pgrst, 'reload schema';
