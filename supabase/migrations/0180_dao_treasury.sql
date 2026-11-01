-- 0180 — Nexow DAO treasury, off-chain half: the credits pool, plus the marketplace
-- DAO fee leg that routes a governance-set share of each sale to the ON-CHAIN USDC
-- treasury.
--
-- The DAO has two treasuries:
--   * USDC lives ON CHAIN in the Realms native treasury (a PDA no key controls; only a
--     passed proposal can move it). Nothing about it is stored here except its
--     address, in dao_params.treasury_owner (0179).
--   * CREDITS are Nexow's own off-chain unit, so their pool is a ledger here. Members
--     contribute from their balance; passed proposals pay out of it. Every movement
--     is one atomic SQL function with an idempotency key, the same shape as the 0018
--     credit RPCs, and every function is service_role only.

-- ---------------------------------------------------------------------------------
-- 1. The pool
-- ---------------------------------------------------------------------------------

create table if not exists public.dao_credit_pool (
  id         smallint primary key default 1 check (id = 1),
  -- Spendable now.
  balance    bigint not null default 0 check (balance >= 0),
  -- Earmarked by passed bounties until they pay out (or are cancelled and released).
  reserved   bigint not null default 0 check (reserved >= 0),
  updated_at timestamptz not null default now()
);

insert into public.dao_credit_pool (id) values (1) on conflict (id) do nothing;

create table if not exists public.dao_credit_pool_ledger (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('contribution', 'payout', 'reserve', 'release')),
  user_id         uuid references public.profiles (id) on delete set null,
  proposal_id     uuid references public.dao_proposals (id) on delete set null,
  amount          bigint not null check (amount > 0),
  balance_after   bigint not null,
  reserved_after  bigint not null,
  idempotency_key text not null unique,
  created_at      timestamptz not null default now()
);

create index if not exists dao_credit_pool_ledger_created_idx on public.dao_credit_pool_ledger (created_at desc);

alter table public.dao_credit_pool enable row level security;
alter table public.dao_credit_pool_ledger enable row level security;

-- The pool total is public (it is the DAO's treasury). Who contributed how much is
-- not: the ledger has no client policy and is read through the server.
drop policy if exists "DAO credit pool is public" on public.dao_credit_pool;
create policy "DAO credit pool is public"
  on public.dao_credit_pool for select
  to anon, authenticated
  using (true);

grant select on table public.dao_credit_pool to anon, authenticated;
grant select, insert, update, delete on table public.dao_credit_pool to service_role;
grant select, insert, update, delete on table public.dao_credit_pool_ledger to service_role;

-- Lot source and usage kind for DAO credits. Full lists (house rule).
alter table public.credit_lots drop constraint if exists credit_lots_source_check;
alter table public.credit_lots
  add constraint credit_lots_source_check
  check (source in ('signup','subscription','purchase','promo','refund','adjust','reward','dao'));

alter table public.ai_usage_events
  drop constraint if exists ai_usage_events_kind_check;
alter table public.ai_usage_events
  add constraint ai_usage_events_kind_check
  check (kind in ('widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow', 'dao'));

-- ---------------------------------------------------------------------------------
-- 2. Contribute: member credits → pool
-- ---------------------------------------------------------------------------------

-- debit_credits (0171) charges least(amount, balance) — right for metering, WRONG for
-- a contribution: asking to give 1,000 with 300 available must fail, not silently
-- give 300. So the available balance (balance − held, i.e. not reserved by a running
-- generation) is checked under the account lock first, and only then debited.
create or replace function public.dao_contribute_credits(p_user_id uuid, p_amount bigint, p_key text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bal      bigint;
  v_held     bigint;
  v_pool     public.dao_credit_pool;
  v_key      text := 'dao:contrib:' || p_key;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive' using errcode = '22023';
  end if;

  -- Replay: same key, same outcome, no second charge.
  if exists (select 1 from public.dao_credit_pool_ledger where idempotency_key = v_key) then
    select balance into v_bal from public.dao_credit_pool where id = 1;
    return v_bal;
  end if;

  select balance, held into v_bal, v_held
    from public.credit_accounts where user_id = p_user_id for update;
  if coalesce(v_bal, 0) - coalesce(v_held, 0) < p_amount then
    raise exception 'insufficient_credits' using errcode = 'P0001';
  end if;

  perform public.debit_credits(
    p_user_id, p_amount, 'dao', 'dao', 'DAO credits pool contribution',
    jsonb_build_object('reason', 'dao_contribution'), v_key
  );

  update public.dao_credit_pool
     set balance = balance + p_amount, updated_at = now()
   where id = 1
  returning * into v_pool;

  insert into public.dao_credit_pool_ledger (kind, user_id, amount, balance_after, reserved_after, idempotency_key)
  values ('contribution', p_user_id, p_amount, v_pool.balance, v_pool.reserved, v_key);

  return v_pool.balance;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 3. Reserve / release (bounties earmark credits when funded)
-- ---------------------------------------------------------------------------------

create or replace function public.dao_pool_reserve(p_proposal uuid, p_amount bigint, p_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool public.dao_credit_pool;
  v_key  text := 'dao:reserve:' || p_key;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive' using errcode = '22023';
  end if;
  if exists (select 1 from public.dao_credit_pool_ledger where idempotency_key = v_key) then
    return true;
  end if;
  select * into v_pool from public.dao_credit_pool where id = 1 for update;
  if v_pool.balance < p_amount then
    raise exception 'pool_insufficient' using errcode = 'P0001';
  end if;
  update public.dao_credit_pool
     set balance = balance - p_amount, reserved = reserved + p_amount, updated_at = now()
   where id = 1
  returning * into v_pool;
  insert into public.dao_credit_pool_ledger (kind, proposal_id, amount, balance_after, reserved_after, idempotency_key)
  values ('reserve', p_proposal, p_amount, v_pool.balance, v_pool.reserved, v_key);
  return true;
end;
$$;

create or replace function public.dao_pool_release(p_proposal uuid, p_amount bigint, p_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool public.dao_credit_pool;
  v_key  text := 'dao:release:' || p_key;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive' using errcode = '22023';
  end if;
  if exists (select 1 from public.dao_credit_pool_ledger where idempotency_key = v_key) then
    return true;
  end if;
  select * into v_pool from public.dao_credit_pool where id = 1 for update;
  if v_pool.reserved < p_amount then
    raise exception 'pool_reserved_insufficient' using errcode = 'P0001';
  end if;
  update public.dao_credit_pool
     set balance = balance + p_amount, reserved = reserved - p_amount, updated_at = now()
   where id = 1
  returning * into v_pool;
  insert into public.dao_credit_pool_ledger (kind, proposal_id, amount, balance_after, reserved_after, idempotency_key)
  values ('release', p_proposal, p_amount, v_pool.balance, v_pool.reserved, v_key);
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Payout: pool → member, as a real credit lot
-- ---------------------------------------------------------------------------------

-- Debits the pool (from `reserved` when the payout settles an earmark) and grants a
-- 'dao' lot through grant_credits, whose own idempotency key makes a replay a no-op.
-- Both halves share one transaction: the pool can never be debited without the
-- member being credited, or the reverse.
create or replace function public.dao_pool_payout(
  p_proposal      uuid,
  p_user_id       uuid,
  p_amount        bigint,
  p_key           text,
  p_from_reserved boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pool public.dao_credit_pool;
  v_key  text := 'dao:payout:' || p_key;
  v_lot  uuid;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive' using errcode = '22023';
  end if;
  if exists (select 1 from public.dao_credit_pool_ledger where idempotency_key = v_key) then
    select l.id into v_lot from public.credit_lots l where l.idempotency_key = v_key;
    return v_lot;
  end if;

  select * into v_pool from public.dao_credit_pool where id = 1 for update;
  if p_from_reserved then
    if v_pool.reserved < p_amount then
      raise exception 'pool_reserved_insufficient' using errcode = 'P0001';
    end if;
    update public.dao_credit_pool set reserved = reserved - p_amount, updated_at = now()
     where id = 1 returning * into v_pool;
  else
    if v_pool.balance < p_amount then
      raise exception 'pool_insufficient' using errcode = 'P0001';
    end if;
    update public.dao_credit_pool set balance = balance - p_amount, updated_at = now()
     where id = 1 returning * into v_pool;
  end if;

  v_lot := public.grant_credits(
    p_user_id, p_amount, 'dao', 30, null, v_key, null,
    jsonb_build_object('reason', 'dao_payout', 'proposal', p_proposal)
  );

  insert into public.dao_credit_pool_ledger (kind, user_id, proposal_id, amount, balance_after, reserved_after, idempotency_key)
  values ('payout', p_user_id, p_proposal, p_amount, v_pool.balance, v_pool.reserved, v_key);

  return v_lot;
end;
$$;

revoke all on function public.dao_contribute_credits(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.dao_pool_reserve(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.dao_pool_release(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.dao_pool_payout(uuid, uuid, bigint, text, boolean) from public, anon, authenticated;
grant execute on function public.dao_contribute_credits(uuid, bigint, text) to service_role;
grant execute on function public.dao_pool_reserve(uuid, bigint, text) to service_role;
grant execute on function public.dao_pool_release(uuid, bigint, text) to service_role;
grant execute on function public.dao_pool_payout(uuid, uuid, bigint, text, boolean) to service_role;

-- ---------------------------------------------------------------------------------
-- 5. Marketplace DAO fee leg
-- ---------------------------------------------------------------------------------

-- The fee is a BUYER-SIDE SURCHARGE paid to the on-chain treasury, on top of the
-- price. The seller's leg and every royalty are computed from the price exactly as
-- before, so the seller terms ("Nexow takes no cut") stay true: the seller is paid
-- what they listed for. The fee defaults to 0 bps — nothing about checkout changes
-- until a revenue-share proposal passes and the server applies it through
-- dao_set_param (0179), which the dao_params check caps at 500 bps.
alter table public.marketplace_order_payouts
  drop constraint if exists marketplace_order_payouts_kind_check;
alter table public.marketplace_order_payouts
  add constraint marketplace_order_payouts_kind_check
  check (kind in ('seller', 'royalty', 'dao'));

-- Re-stated from 0111 (same signature, so `create or replace` replaces it in place);
-- the only additions are the DAO leg in the split and nothing else.
create or replace function public.create_marketplace_order(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_asset     public.marketplace_assets;
  v_order     public.marketplace_orders;
  v_seller    text;
  v_cents     bigint;
  v_spent     bigint := 0;
  v_leg       record;
  v_amount    numeric(12, 2);
  v_payouts   jsonb;
  v_fee_bps   numeric;
  v_treasury  text;
  v_fee       numeric(12, 2);
begin
  if v_uid is null then
    raise exception 'sign in to buy' using errcode = '42501';
  end if;

  select * into v_asset from public.marketplace_assets where id = p_asset_id and not unlisted;
  if not found then
    raise exception 'unknown asset' using errcode = '23503';
  end if;
  if v_asset.price_usdc <= 0 then
    raise exception 'this asset is free' using errcode = '22023';
  end if;
  if v_asset.author_id = v_uid then
    raise exception 'you already own this asset' using errcode = '22023';
  end if;
  if length(btrim(v_asset.seller_wallet)) < 32 then
    raise exception 'this listing has no payout wallet' using errcode = '22023';
  end if;

  -- Expire stale attempts before looking for a reusable one.
  update public.marketplace_orders o
    set status = 'expired'
    where o.buyer_id = v_uid and o.status = 'pending' and o.expires_at < now();

  select o.* into v_order
    from public.marketplace_orders o
    where o.buyer_id = v_uid
      and o.asset_id = p_asset_id
      and o.status = 'pending'
      and o.expires_at > now()
    order by o.created_at desc
    limit 1;

  -- Reuse an open attempt only while it still quotes the CURRENT terms; if the
  -- author repriced (or repointed their wallet) mid-checkout, retire it and quote
  -- today's price rather than letting a buyer settle yesterday's.
  if found
     and (v_order.amount_usdc is distinct from v_asset.price_usdc
          or v_order.seller_wallet is distinct from btrim(v_asset.seller_wallet)) then
    update public.marketplace_orders o set status = 'expired' where o.id = v_order.id;
    v_order := null;
  end if;

  if v_order.id is null then
    insert into public.marketplace_orders (
      asset_id, root_id, kind, title, seller_id, seller_wallet, buyer_id, amount_usdc
    ) values (
      v_asset.id, v_asset.root_id, v_asset.kind, v_asset.title,
      v_asset.author_id, btrim(v_asset.seller_wallet), v_uid, v_asset.price_usdc
    )
    returning * into v_order;

    -- THE SPLIT. Computed once, when the order is opened, and never recomputed: the
    -- buyer signs a transaction against these exact legs, and a split that could move
    -- underneath a signed transaction is a split the verifier could never confirm.
    --
    -- Whole cents throughout, with the seller taking the remainder, so the legs sum to
    -- exactly the quoted total instead of drifting by a cent per ancestor.
    v_cents := round(v_order.amount_usdc * 100)::bigint;

    for v_leg in
      select * from public.marketplace_royalty_chain(v_asset.id, v_asset.author_id)
    loop
      v_amount := (v_cents * v_leg.bps / 10000)::bigint / 100.0;
      -- A royalty that rounds to nothing is not worth a transfer instruction, an
      -- account rent the buyer pays, or a leg the verifier has to confirm.
      continue when v_amount <= 0;
      v_spent := v_spent + round(v_amount * 100)::bigint;
      insert into public.marketplace_order_payouts (
        order_id, kind, recipient_id, recipient_username, recipient_wallet, amount_usdc, bps, depth
      ) values (
        v_order.id, 'royalty', v_leg.recipient_id, v_leg.recipient_username,
        v_leg.recipient_wallet, v_amount, v_leg.bps, v_leg.depth
      );
    end loop;

    insert into public.marketplace_order_payouts (
      order_id, kind, recipient_id, recipient_username, recipient_wallet, amount_usdc, bps, depth
    ) values (
      v_order.id, 'seller', v_asset.author_id, coalesce(v_asset.author_username, ''),
      btrim(v_asset.seller_wallet), (v_cents - v_spent)::bigint / 100.0, 0, 0
    );

    -- THE DAO LEG (0180): a surcharge on top of the price, to the on-chain treasury.
    -- Skipped unless governance set a fee AND the treasury address is configured; a
    -- fee that rounds to under a cent is not worth a transfer.
    select case when jsonb_typeof(value) = 'number' then (value)::text::numeric else 0 end
      into v_fee_bps from public.dao_params where key = 'dao_fee_bps';
    select case when jsonb_typeof(value) = 'string' then value #>> '{}' else null end
      into v_treasury from public.dao_params where key = 'treasury_owner';
    if coalesce(v_fee_bps, 0) > 0 and v_treasury is not null and public.is_base58_address(v_treasury) then
      v_fee := (v_cents * least(v_fee_bps, 500) / 10000)::bigint / 100.0;
      if v_fee > 0 then
        insert into public.marketplace_order_payouts (
          order_id, kind, recipient_id, recipient_username, recipient_wallet, amount_usdc, bps, depth
        ) values (
          v_order.id, 'dao', null, 'Nexow DAO', v_treasury, v_fee, least(v_fee_bps, 500)::integer, 0
        );
      end if;
    end if;
  end if;

  select coalesce(pr.username, v_asset.author_username) into v_seller
    from public.profiles pr where pr.id = v_asset.author_id;

  -- Ordered seller-first so the client builds the transaction the same way every time
  -- (and so a truncated display still shows the principal payment); the DAO leg last.
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'kind', p.kind,
             'wallet', p.recipient_wallet,
             'username', p.recipient_username,
             'amountUsdc', p.amount_usdc,
             'bps', p.bps,
             'depth', p.depth
           )
           order by case when p.kind = 'seller' then 0 when p.kind = 'royalty' then 1 else 2 end, p.depth
         ), '[]'::jsonb)
    into v_payouts
    from public.marketplace_order_payouts p
   where p.order_id = v_order.id;

  return jsonb_build_object(
    'orderId', v_order.id,
    'assetId', v_order.asset_id,
    'rootId', v_order.root_id,
    'title', v_order.title,
    'kind', v_order.kind,
    'amountUsdc', v_order.amount_usdc,
    'currency', v_order.currency,
    'chain', v_order.chain,
    'sellerWallet', v_order.seller_wallet,
    'sellerName', coalesce(v_seller, v_asset.author_username),
    'status', v_order.status,
    'expiresAt', v_order.expires_at,
    'payouts', v_payouts
  );
end;
$$;

grant execute on function public.create_marketplace_order(uuid) to authenticated;

notify pgrst, 'reload schema';
