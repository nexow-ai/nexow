-- Badge credit rewards: every reputation badge tier and medal pays REAL credits
-- into the prepaid ledger (the balance a widget build spends), once.
--
-- The client computes its own badges from data it can already read, so it can
-- never be the thing that mints credits. The flow is:
--   1. the client notices an earned badge with no badge_rewards row and pokes
--      POST /api/reputation/claim-rewards;
--   2. the route recomputes the account's stats with the service role (the same
--      query list the client uses, plus reputation_widgets_built below), runs the
--      same pure engine, and calls claim_badge_rewards with what IT found earned;
--   3. claim_badge_rewards pays each (badge, tier) exactly once — the primary key
--      on badge_rewards is the claim, and the grant_credits idempotency key is
--      the money's own replay guard on top of it.
--
-- Reward lots use source 'reward', priority 30 (same band as the signup grant:
-- free credits burn before purchased ones) and never expire.

-- 1. A new provenance for free credits.
alter table public.credit_lots drop constraint if exists credit_lots_source_check;
alter table public.credit_lots
  add constraint credit_lots_source_check
  check (source in ('signup','subscription','purchase','promo','refund','adjust','reward'));

-- 2. The claim ledger: one row per (user, badge, tier) ever paid.
create table if not exists public.badge_rewards (
  user_id     uuid not null references auth.users on delete cascade,
  badge_id    text not null,
  -- 1..3 = bronze/silver/gold; rare + legendary medals are stored at 3.
  tier        smallint not null check (tier between 1 and 3),
  credits     bigint not null check (credits > 0),
  lot_id      uuid references public.credit_lots (id) on delete set null,
  granted_at  timestamptz not null default now(),
  -- Named: claim_badge_rewards targets it by name, because inside a function that
  -- RETURNS TABLE (badge_id, tier, …) those column names are also variables and a
  -- bare `on conflict (user_id, badge_id, tier)` is ambiguous.
  constraint badge_rewards_pkey primary key (user_id, badge_id, tier)
);

alter table public.badge_rewards enable row level security;

-- Owners read their own claims (the client uses this to know what is still owed);
-- nobody writes through PostgREST — claim_badge_rewards is the only writer.
drop policy if exists "own badge rewards" on public.badge_rewards;
create policy "own badge rewards" on public.badge_rewards
  for select using (auth.uid() = user_id);

-- Privileges are explicit here, as in 0018: owners read (RLS narrows it to their
-- rows); the service role reads for the claim route. Nobody but the RPC writes.
grant select on table public.badge_rewards to authenticated;
grant select, insert, update, delete on table public.badge_rewards to service_role;

-- 3. Server-side count of BUILT widgets: the client counts its hydrated library
--    store, which the server cannot see; the replicated `library` docs carry the
--    same entries. Mirrors isDraftEntry(): an entry with no versions but a chat
--    is a resumable draft, not a built widget. Tombstones don't count.
create or replace function public.reputation_widgets_built(p_user_id uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  with entries as (
    select
      case when jsonb_typeof(data->'versions') = 'array' then jsonb_array_length(data->'versions') else 0 end as versions,
      case when jsonb_typeof(data->'chat') = 'array' then jsonb_array_length(data->'chat') else 0 end as chat
    from public.user_docs
    where user_id = p_user_id
      and collection = 'library'
      and not deleted
  )
  select count(*)::int from entries where not (versions = 0 and chat > 0);
$$;

-- 4. Pay a batch of (badge, tier, credits) once each. Returns one row per input
--    saying whether THIS call paid it (granted=false → already paid earlier, or by
--    a concurrent call that won the insert). Atomic per call: the claim row and
--    the lot land together or not at all.
create or replace function public.claim_badge_rewards(
  p_user_id uuid,
  p_rewards jsonb
)
returns table (badge_id text, tier int, credits bigint, granted boolean, lot_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_badge text;
  v_tier int;
  v_credits bigint;
  v_lot uuid;
  v_inserted boolean;
begin
  if p_user_id is null then raise exception 'missing user'; end if;
  if p_rewards is null or jsonb_typeof(p_rewards) <> 'array' then
    raise exception 'rewards must be a json array';
  end if;

  for r in select value from jsonb_array_elements(p_rewards) loop
    v_badge := r.value->>'badge';
    v_tier := (r.value->>'tier')::int;
    v_credits := (r.value->>'credits')::bigint;
    if v_badge is null or v_badge = '' or v_tier is null or v_tier < 1 or v_tier > 3 then
      raise exception 'invalid reward entry: %', r.value;
    end if;
    if v_credits is null or v_credits <= 0 then
      raise exception 'invalid reward credits: %', r.value;
    end if;

    insert into public.badge_rewards (user_id, badge_id, tier, credits)
      values (p_user_id, v_badge, v_tier, v_credits)
      on conflict on constraint badge_rewards_pkey do nothing;
    v_inserted := found;

    if v_inserted then
      v_lot := public.grant_credits(
        p_user_id,
        v_credits,
        'reward',
        30,
        null,
        'badge:' || p_user_id::text || ':' || v_badge || ':' || v_tier::text,
        null,
        jsonb_build_object('reason', 'badge_reward', 'badge', v_badge, 'tier', v_tier)
      );
      update public.badge_rewards b set lot_id = v_lot
        where b.user_id = p_user_id and b.badge_id = v_badge and b.tier = v_tier;
    else
      select b.lot_id, b.credits into v_lot, v_credits from public.badge_rewards b
        where b.user_id = p_user_id and b.badge_id = v_badge and b.tier = v_tier;
    end if;

    badge_id := v_badge;
    tier := v_tier;
    credits := v_credits;
    granted := v_inserted;
    lot_id := v_lot;
    return next;
  end loop;
  return;
end;
$$;

-- Service role only: the route is the trusted computer, PostgREST callers never
-- reach either function.
revoke all on function public.reputation_widgets_built(uuid) from public;
revoke all on function public.claim_badge_rewards(uuid, jsonb) from public;
grant execute on function public.reputation_widgets_built(uuid) to service_role;
grant execute on function public.claim_badge_rewards(uuid, jsonb) to service_role;
