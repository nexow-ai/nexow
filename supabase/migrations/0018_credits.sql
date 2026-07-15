-- Prepaid AI credits — the authoritative, real-time balance that gates platform-mode
-- codegen (the routes that spend Nexow's own Anthropic key). Stripe is only the
-- payment rail: subscriptions/top-ups feed credits into this ledger via webhooks, but
-- Stripe never gates a request (its billing credits reconcile only at invoice time, so
-- it cannot enforce "can't spend more than the user paid for" in real time — we do).
--
-- Money-safety invariant: a platform generation reserves a worst-case hold BEFORE the
-- Anthropic call, the reservation caps the call's max_tokens, and settle can only ever
-- charge <= the hold. All balance mutation happens inside SECURITY DEFINER functions
-- that lock ONE credit_accounts row per user (so concurrent requests serialize and can
-- never over-commit), and CHECK constraints make an overdraw physically uncommittable.
-- Clients get read-only RLS on their own rows; every write is service_role / definer.
--
-- Apply after 0001–0017 (Supabase SQL editor or `supabase db push`).

-- ═══════════════════════════════════════ tables ═══════════════════════════════════════

-- One fast-path aggregate row per user. balance == SUM(active lots.remaining),
-- held == SUM(active holds.amount). available = balance - held. This row is the lock
-- target for reserve/settle, so per-user requests serialize on it and different users
-- never contend. Also carries the Stripe subscription/plan state.
create table if not exists public.credit_accounts (
  user_id              uuid primary key references auth.users on delete cascade,
  balance              bigint not null default 0 check (balance >= 0),
  held                 bigint not null default 0 check (held >= 0),
  stripe_customer_id   text unique,
  plan_key             text not null default 'free'
                         check (plan_key in ('free','supporter','sponsor','partner')),
  subscription_status  text,
  current_period_end   timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at           timestamptz not null default now(),
  constraint held_le_balance check (held <= balance)
);

-- Every credit grant, with provenance, burn-down priority and optional expiry.
-- Monthly subscription lots carry expires_at = period end (no roll-over); signup /
-- purchase lots persist. remaining is decremented as generations settle.
create table if not exists public.credit_lots (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users on delete cascade,
  source          text not null check (source in ('signup','subscription','purchase','promo','refund','adjust')),
  amount          bigint not null check (amount > 0),
  remaining       bigint not null check (remaining >= 0),
  priority        int not null default 100,        -- lower burns first
  granted_at      timestamptz not null default now(),
  expires_at      timestamptz,                      -- null = never
  stripe_ref      text,                             -- invoice / payment_intent id
  idempotency_key text not null unique,             -- blocks double-grant on replay
  meta            jsonb not null default '{}'::jsonb,
  constraint remaining_le_amount check (remaining <= amount)
);
create index if not exists credit_lots_burn_idx
  on public.credit_lots (user_id, priority, expires_at nulls last, granted_at)
  where remaining > 0;
create index if not exists credit_lots_expiry_idx
  on public.credit_lots (expires_at) where remaining > 0 and expires_at is not null;

-- One reservation per platform generation attempt. Two-phase settle for crash safety:
-- the route writes pending_actual/pending_usage FIRST, then settle flips status. If the
-- worker dies between the two, the reconcile sweep finishes the hold from pending_*
-- (a completed generation is never silently refunded). status active -> settled|released.
create table if not exists public.credit_holds (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users on delete cascade,
  amount          bigint not null check (amount > 0),   -- reserved worst-case
  status          text not null default 'active'
                    check (status in ('active','settled','released')),
  route           text not null,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,                 -- stale-hold sweep boundary
  pending_actual  bigint,                               -- set just before settle
  pending_usage   jsonb,
  settled_amount  bigint,
  settled_at      timestamptz,
  idempotency_key text not null unique,
  meta            jsonb not null default '{}'::jsonb
);
create index if not exists credit_holds_active_idx
  on public.credit_holds (expires_at) where status = 'active';

-- Append-only audit trail. amount is signed (grant +, hold -, settle -, release +,
-- expire -). balance_after snapshots the account balance immediately after the op.
create table if not exists public.credit_ledger (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users on delete cascade,
  type            text not null check (type in ('grant','hold','settle','release','expire','refund','adjust')),
  amount          bigint not null,
  hold_id         uuid references public.credit_holds(id),
  lot_id          uuid references public.credit_lots(id),
  balance_after   bigint not null,
  usage           jsonb,
  idempotency_key text unique,
  created_at      timestamptz not null default now(),
  meta            jsonb not null default '{}'::jsonb
);
create index if not exists credit_ledger_user_idx on public.credit_ledger (user_id, created_at desc);

-- Server-authoritative mirror of the client app/account/usageDb.ts UsageEvent, linked
-- to the ledger + hold. Source of truth for PLATFORM-mode usage/credits (the client
-- IndexedDB copy stays only for private/BYOK mode, which never spends credits).
create table if not exists public.ai_usage_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users on delete cascade,
  kind       text not null check (kind in ('widget','link','title','bot','agent')),
  mode       text not null default 'platform',
  model      text not null,
  label      text,
  usage      jsonb not null,          -- {inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens}
  credits    bigint not null,
  hold_id    uuid references public.credit_holds(id),
  ledger_id  uuid references public.credit_ledger(id),
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_events_user_idx on public.ai_usage_events (user_id, created_at desc);

-- Webhook idempotency. Insert-on-conflict-do-nothing == "already processed".
create table if not exists public.stripe_events (
  id           text primary key,           -- Stripe event id (evt_…)
  type         text not null,
  received_at  timestamptz not null default now(),
  processed_at timestamptz
);

-- ═════════════════════════════════════════ RLS ════════════════════════════════════════
-- Owner-read only. NO client insert/update/delete policies exist anywhere, so RLS denies
-- every client write; all mutation is service_role / SECURITY DEFINER. credit_accounts'
-- Stripe columns are readable by the owner (needed for the balance/plan UI).

alter table public.credit_accounts enable row level security;
alter table public.credit_lots     enable row level security;
alter table public.credit_holds    enable row level security;
alter table public.credit_ledger   enable row level security;
alter table public.ai_usage_events enable row level security;
alter table public.stripe_events   enable row level security;

drop policy if exists "own credit account" on public.credit_accounts;
create policy "own credit account" on public.credit_accounts
  for select using ((select auth.uid()) = user_id);

drop policy if exists "own lots" on public.credit_lots;
create policy "own lots" on public.credit_lots
  for select using ((select auth.uid()) = user_id);

drop policy if exists "own holds" on public.credit_holds;
create policy "own holds" on public.credit_holds
  for select using ((select auth.uid()) = user_id);

drop policy if exists "own ledger" on public.credit_ledger;
create policy "own ledger" on public.credit_ledger
  for select using ((select auth.uid()) = user_id);

drop policy if exists "own usage" on public.ai_usage_events;
create policy "own usage" on public.ai_usage_events
  for select using ((select auth.uid()) = user_id);
-- stripe_events: no select policy → clients can't read it at all.

grant select on table public.credit_accounts, public.credit_lots, public.credit_holds,
  public.credit_ledger, public.ai_usage_events to authenticated;

grant select, insert, update, delete on table
  public.credit_accounts, public.credit_lots, public.credit_holds, public.credit_ledger,
  public.ai_usage_events, public.stripe_events to service_role;

-- ══════════════════════════════════════ functions ═════════════════════════════════════
-- All SECURITY DEFINER + `set search_path = ''` (schema-qualify everything), taking an
-- explicit p_user_id (they run under the eventless/service-role client, no auth.uid()).
-- Locked to service_role via revoke/grant at the bottom.

-- _burn_lots: decrement `remaining` across a user's non-expired lots in burn order
-- (priority, then soonest-expiring, then oldest). Locks the rows it touches.
create or replace function public._burn_lots(p_user_id uuid, p_amount bigint)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_left bigint := p_amount;
  r record;
  v_take bigint;
begin
  if v_left <= 0 then return; end if;
  for r in
    select id, remaining from public.credit_lots
    where user_id = p_user_id and remaining > 0 and (expires_at is null or expires_at > now())
    order by priority asc, expires_at asc nulls last, granted_at asc
    for update
  loop
    exit when v_left <= 0;
    v_take := least(v_left, r.remaining);
    update public.credit_lots set remaining = remaining - v_take where id = r.id;
    v_left := v_left - v_take;
  end loop;
end;
$$;

-- reserve_credits: take a worst-case hold BEFORE the Anthropic call. Idempotent on
-- p_idempotency_key. Returns (hold_id, granted). granted = 0 (and no hold) when the
-- available balance is below p_min — the route maps that to HTTP 402. Otherwise
-- granted = least(p_estimate, available); the route caps max_tokens by `granted`, so a
-- low-balance user gets a smaller generation but never overspends.
create or replace function public.reserve_credits(
  p_user_id uuid,
  p_estimate bigint,
  p_min bigint,
  p_idempotency_key text,
  p_route text,
  p_ttl_seconds int default 300
)
returns table (hold_id uuid, granted bigint)
language plpgsql security definer set search_path = ''
as $$
declare
  v_acct public.credit_accounts%rowtype;
  v_hold public.credit_holds%rowtype;
  v_avail bigint;
  v_grant bigint;
  v_new uuid;
begin
  if p_estimate <= 0 or p_min <= 0 then
    raise exception 'invalid reserve amount';
  end if;

  -- Retry with the same key → return the existing hold (idempotent).
  select * into v_hold from public.credit_holds where idempotency_key = p_idempotency_key;
  if found then
    return query select v_hold.id, v_hold.amount;
    return;
  end if;

  select * into v_acct from public.credit_accounts where user_id = p_user_id for update;  -- the lock
  v_avail := coalesce(v_acct.balance, 0) - coalesce(v_acct.held, 0);
  if not found or v_avail < p_min then
    return query select null::uuid, 0::bigint;   -- 402
    return;
  end if;

  v_grant := least(p_estimate, v_avail);
  update public.credit_accounts
    set held = held + v_grant, updated_at = now()
    where user_id = p_user_id;
  insert into public.credit_holds (user_id, amount, route, expires_at, idempotency_key)
    values (p_user_id, v_grant, p_route, now() + make_interval(secs => p_ttl_seconds), p_idempotency_key)
    returning id into v_new;
  insert into public.credit_ledger (user_id, type, amount, hold_id, balance_after, idempotency_key)
    values (p_user_id, 'hold', -v_grant, v_new, v_acct.balance, p_idempotency_key || ':hold');

  return query select v_new, v_grant;
end;
$$;

-- record_pending: phase 1 of settle — persist the real usage/charge on the hold BEFORE
-- the finalize, so a crash between here and settle is recoverable by the sweep.
create or replace function public.record_pending(
  p_hold_id uuid,
  p_actual bigint,
  p_usage jsonb,
  p_model text,
  p_kind text,
  p_label text
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.credit_holds
    set pending_actual = greatest(0, p_actual),
        pending_usage  = p_usage,
        meta = meta || jsonb_build_object('model', p_model, 'kind', p_kind, 'label', left(coalesce(p_label, ''), 200))
    where id = p_hold_id and status = 'active';
end;
$$;

-- settle_credits: phase 2 — finalize the hold from pending_*. charge = least(pending,
-- amount) (never > reserved); refund the unused difference; burn lots; write the usage
-- event. Idempotent: a settled/released hold returns the current balance unchanged.
create or replace function public.settle_credits(p_hold_id uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_hold public.credit_holds%rowtype;
  v_charge bigint;
  v_bal bigint;
  v_ledger uuid;
begin
  select * into v_hold from public.credit_holds where id = p_hold_id for update;
  if not found then
    raise exception 'hold_not_found';
  end if;
  if v_hold.status <> 'active' then
    select balance into v_bal from public.credit_accounts where user_id = v_hold.user_id;
    return coalesce(v_bal, 0);
  end if;

  v_charge := least(coalesce(v_hold.pending_actual, 0), v_hold.amount);   -- clamp to reserved
  perform 1 from public.credit_accounts where user_id = v_hold.user_id for update;
  update public.credit_accounts
    set held = held - v_hold.amount, balance = balance - v_charge, updated_at = now()
    where user_id = v_hold.user_id
    returning balance into v_bal;
  update public.credit_holds
    set status = 'settled', settled_amount = v_charge, settled_at = now()
    where id = p_hold_id;

  perform public._burn_lots(v_hold.user_id, v_charge);

  insert into public.credit_ledger (user_id, type, amount, hold_id, balance_after, usage, meta)
    values (v_hold.user_id, 'settle', -v_charge, p_hold_id, v_bal, v_hold.pending_usage, v_hold.meta)
    returning id into v_ledger;
  if v_charge > 0 and v_hold.pending_usage is not null then
    insert into public.ai_usage_events (user_id, kind, model, label, usage, credits, hold_id, ledger_id)
      values (
        v_hold.user_id,
        coalesce(v_hold.meta ->> 'kind', 'widget'),
        coalesce(v_hold.meta ->> 'model', 'unknown'),
        v_hold.meta ->> 'label',
        v_hold.pending_usage,
        v_charge,
        p_hold_id,
        v_ledger
      );
  end if;
  return v_bal;
end;
$$;

-- release_hold: full refund, no charge — for an Anthropic error / zero-usage generation,
-- or a stale hold that recorded no pending (route died before finishing).
create or replace function public.release_hold(p_hold_id uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_hold public.credit_holds%rowtype;
  v_bal bigint;
begin
  select * into v_hold from public.credit_holds where id = p_hold_id for update;
  if not found or v_hold.status <> 'active' then
    select balance into v_bal from public.credit_accounts where user_id = coalesce(v_hold.user_id, p_hold_id::uuid);
    return coalesce(v_bal, 0);
  end if;
  update public.credit_accounts
    set held = held - v_hold.amount, updated_at = now()
    where user_id = v_hold.user_id
    returning balance into v_bal;
  update public.credit_holds set status = 'released', settled_amount = 0, settled_at = now() where id = p_hold_id;
  insert into public.credit_ledger (user_id, type, amount, hold_id, balance_after)
    values (v_hold.user_id, 'release', v_hold.amount, p_hold_id, v_bal);
  return v_bal;
end;
$$;

-- grant_credits: create a lot + bump balance atomically. Idempotent on p_idempotency_key
-- (returns the existing lot id on replay → webhook/trigger double-fire is safe).
create or replace function public.grant_credits(
  p_user_id uuid,
  p_amount bigint,
  p_source text,
  p_priority int,
  p_expires_at timestamptz,
  p_idempotency_key text,
  p_stripe_ref text default null,
  p_meta jsonb default '{}'::jsonb
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_lot uuid;
  v_bal bigint;
begin
  if p_amount <= 0 then raise exception 'invalid grant amount'; end if;
  select id into v_lot from public.credit_lots where idempotency_key = p_idempotency_key;
  if found then return v_lot; end if;                       -- replay: no-op

  insert into public.credit_accounts (user_id) values (p_user_id) on conflict (user_id) do nothing;
  insert into public.credit_lots (user_id, source, amount, remaining, priority, expires_at, stripe_ref, idempotency_key, meta)
    values (p_user_id, p_source, p_amount, p_amount, p_priority, p_expires_at, p_stripe_ref, p_idempotency_key, p_meta)
    returning id into v_lot;
  update public.credit_accounts
    set balance = balance + p_amount, updated_at = now()
    where user_id = p_user_id
    returning balance into v_bal;
  insert into public.credit_ledger (user_id, type, amount, lot_id, balance_after, idempotency_key, meta)
    values (p_user_id, 'grant', p_amount, v_lot, v_bal, p_idempotency_key || ':grant', jsonb_build_object('source', p_source));
  return v_lot;
end;
$$;

-- reset_plan_credits: the monthly re-grant on invoice.paid. Idempotent on
-- p_idempotency_key (the invoice id). Zeroes prior 'subscription' lots (no roll-over)
-- then grants the new month's allotment expiring at the period end (+ small grace).
create or replace function public.reset_plan_credits(
  p_user_id uuid,
  p_amount bigint,
  p_expires_at timestamptz,
  p_idempotency_key text,
  p_stripe_ref text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_lot uuid;
  v_bal bigint;
  v_free bigint;
  v_take bigint;
begin
  select id into v_lot from public.credit_lots where idempotency_key = p_idempotency_key;
  if found then return v_lot; end if;                       -- replay

  perform 1 from public.credit_accounts where user_id = p_user_id for update;
  insert into public.credit_accounts (user_id) values (p_user_id) on conflict (user_id) do nothing;

  -- Expire the free portion of prior subscription lots (leave any credits currently
  -- backing an open hold; the sweep cleans the remnant after that hold settles).
  -- Track the free budget with a running counter — balance mutates as we go, so a
  -- per-row recompute would go stale and could over-expire below `held`.
  select balance - held into v_free from public.credit_accounts where user_id = p_user_id;
  if coalesce(v_free, 0) > 0 then
    for r in
      select id, remaining from public.credit_lots
      where user_id = p_user_id and source = 'subscription' and remaining > 0
      order by granted_at asc
      for update
    loop
      exit when v_free <= 0;
      v_take := least(r.remaining, v_free);
      update public.credit_lots set remaining = remaining - v_take where id = r.id;
      update public.credit_accounts set balance = balance - v_take, updated_at = now()
        where user_id = p_user_id returning balance into v_bal;
      insert into public.credit_ledger (user_id, type, amount, lot_id, balance_after, meta)
        values (p_user_id, 'expire', -v_take, r.id, v_bal, jsonb_build_object('source', 'subscription', 'reason', 'renewal'));
      v_free := v_free - v_take;
    end loop;
  end if;

  return public.grant_credits(p_user_id, p_amount, 'subscription', 20, p_expires_at, p_idempotency_key, p_stripe_ref);
end;
$$;

-- expire_lots: reconcile sweep — remove expired credits down to the free portion so an
-- open hold is never invalidated (held <= balance preserved). Returns the number of
-- accounts touched.
create or replace function public.expire_lots(p_now timestamptz default now())
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  a record;
  r record;
  v_free bigint;
  v_take bigint;
  v_bal bigint;
  v_count int := 0;
begin
  for a in
    select distinct user_id from public.credit_lots
    where remaining > 0 and expires_at is not null and expires_at <= p_now
  loop
    perform 1 from public.credit_accounts where user_id = a.user_id for update;
    select balance - held into v_free from public.credit_accounts where user_id = a.user_id;
    if coalesce(v_free, 0) <= 0 then continue; end if;
    for r in
      select id, remaining from public.credit_lots
      where user_id = a.user_id and remaining > 0 and expires_at is not null and expires_at <= p_now
      order by expires_at asc
      for update
    loop
      exit when v_free <= 0;
      v_take := least(r.remaining, v_free);
      update public.credit_lots set remaining = remaining - v_take where id = r.id;
      update public.credit_accounts set balance = balance - v_take, updated_at = now()
        where user_id = a.user_id returning balance into v_bal;
      insert into public.credit_ledger (user_id, type, amount, lot_id, balance_after, meta)
        values (a.user_id, 'expire', -v_take, r.id, v_bal, jsonb_build_object('reason', 'expired'));
      v_free := v_free - v_take;
    end loop;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- release_stale_holds: reconcile sweep — finish holds whose route crashed. Holds past
-- expires_at WITH a recorded pending_actual are settled from pending_* (generation
-- completed, DB finalize was lost → we still collect); those WITHOUT are released
-- (generation never completed → refund). Returns the number of holds resolved.
create or replace function public.release_stale_holds(p_now timestamptz default now())
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  h record;
  v_count int := 0;
begin
  for h in
    select id, pending_actual from public.credit_holds
    where status = 'active' and expires_at <= p_now
  loop
    if h.pending_actual is not null then
      perform public.settle_credits(h.id);
    else
      perform public.release_hold(h.id);
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ═══════════════════════════════════ signup grant ═════════════════════════════════════
-- A separate after-insert trigger on auth.users (keeps credit logic isolated from
-- handle_new_user). Grants the signup bonus once per user; idempotent via the
-- 'signup:'||id key. credit_accounts references auth.users (not profiles), so this has
-- no ordering dependency on the profile-seeding trigger.

create or replace function public.grant_signup_credits()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.grant_credits(new.id, 10000, 'signup', 30, null, 'signup:' || new.id::text, null,
    jsonb_build_object('reason', 'signup_bonus'));
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_credits on auth.users;
create trigger on_auth_user_created_credits
  after insert on auth.users
  for each row execute procedure public.grant_signup_credits();

-- Backfill existing users (idempotent: grant_credits no-ops on the 'signup:'||id key).
insert into public.credit_accounts (user_id)
  select id from auth.users on conflict (user_id) do nothing;
do $$
declare u record;
begin
  for u in select id from auth.users loop
    perform public.grant_credits(u.id, 10000, 'signup', 30, null, 'signup:' || u.id::text, null,
      jsonb_build_object('reason', 'signup_bonus_backfill'));
  end loop;
end;
$$;

-- ══════════════════════════════ function grants (service_role only) ════════════════════
-- Credit mutation must only ever originate server-side. Never grant to authenticated.

revoke all on function public._burn_lots(uuid, bigint) from public;
revoke all on function public.reserve_credits(uuid, bigint, bigint, text, text, int) from public;
revoke all on function public.record_pending(uuid, bigint, jsonb, text, text, text) from public;
revoke all on function public.settle_credits(uuid) from public;
revoke all on function public.release_hold(uuid) from public;
revoke all on function public.grant_credits(uuid, bigint, text, int, timestamptz, text, text, jsonb) from public;
revoke all on function public.reset_plan_credits(uuid, bigint, timestamptz, text, text) from public;
revoke all on function public.expire_lots(timestamptz) from public;
revoke all on function public.release_stale_holds(timestamptz) from public;

grant execute on function public.reserve_credits(uuid, bigint, bigint, text, text, int) to service_role;
grant execute on function public.record_pending(uuid, bigint, jsonb, text, text, text) to service_role;
grant execute on function public.settle_credits(uuid) to service_role;
grant execute on function public.release_hold(uuid) to service_role;
grant execute on function public.grant_credits(uuid, bigint, text, int, timestamptz, text, text, jsonb) to service_role;
grant execute on function public.reset_plan_credits(uuid, bigint, timestamptz, text, text) to service_role;
grant execute on function public.expire_lots(timestamptz) to service_role;
grant execute on function public.release_stale_holds(timestamptz) to service_role;
