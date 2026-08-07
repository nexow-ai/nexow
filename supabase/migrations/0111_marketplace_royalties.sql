-- ---------------------------------------------------------------------------------
-- ROYALTIES — paying the people a remake was built on, in the same transaction that
-- pays the person selling it.
--
-- The marketplace already models a widget as a lineage: install someone's work, change
-- it, publish it, and the new listing records the one it descends from. What that
-- lineage could not do was carry VALUE. A remake sold for 20 USDC paid 20 USDC to the
-- remaker, and the author of the thing it was built on got a credit line on a card.
--
-- So an author may now attach a royalty to what they publish — at most 30% — which is
-- collected on sales of listings DESCENDED from it. Not on their own sales: a royalty
-- is a claim on derivative work, and charging yourself one is just a rounding error
-- with extra steps.
--
-- ---------------------------------------------------------------------------------
-- HOW THE SPLIT IS DECIDED
--
-- At checkout the server walks the parent chain upward from the listing being bought,
-- nearest ancestor first, and collects each distinct upstream author's royalty. Then:
--
--   * THE 30% CEILING IS ON THE TOTAL, not per ancestor. Five ancestors at 30% each
--     would otherwise be 150% of a sale, which is not a marketplace, it is a joke. The
--     budget is spent nearest-first: the ancestor whose work is most present in what is
--     actually being sold is paid first, and a deep chain exhausts the budget before it
--     reaches the distant past. That also makes each author's own setting predictable
--     for whoever forks them DIRECTLY, which is the relationship they can actually see.
--   * AN AUTHOR IS PAID ONCE. A chain that passes through the same account twice
--     collects at the nearest position and skips the rest.
--   * THE SELLER IS NEVER THEIR OWN ANCESTOR. If they appear upstream, that link is
--     skipped — the remainder is already theirs.
--   * A ROYALTY NOBODY CAN BE PAID IS NOT COLLECTED. An upstream author with no payout
--     wallet is skipped and their share stays with the seller. The alternative is
--     charging a buyer for money that goes nowhere.
--
-- Amounts are computed in whole cents off the order total and the SELLER TAKES THE
-- REMAINDER, so the legs always sum to exactly what the buyer was quoted. Deriving the
-- seller's cut independently would leave rounding dust that either overcharges the
-- buyer or underpays somebody by a cent, forever.
--
-- ---------------------------------------------------------------------------------
-- HOW IT IS ENFORCED
--
-- The split is computed HERE, server-side, at order time, and written into
-- marketplace_order_payouts — one row per leg. The buyer's browser then builds ONE
-- Solana transaction carrying every leg, and the verifier checks that EACH recipient's
-- balance rose by at least its own amount before the order settles. A payment that pays
-- the seller and skips the royalty does not unlock the asset: it is not a partial
-- success, it is a transaction that did not do what it was quoted to do.
--
-- Atomic by construction — one transaction, all legs or none. There is no escrow, no
-- custody and no sweep to go wrong later, which is the same shape the rest of this
-- marketplace already has.
--
-- ROYALTY_BPS IS FROZEN at publication, like everything else that describes what an
-- asset IS. An author who could raise their royalty after someone forked them would be
-- rewriting a deal that was already struck; the way to change terms is to publish a new
-- version, which is what everyone forking from then on sees.
-- ---------------------------------------------------------------------------------

-- ---------------------------------------------------------------------------------
-- 1. The term
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets
  add column if not exists royalty_bps integer not null default 0;

alter table public.marketplace_assets drop constraint if exists marketplace_assets_royalty_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_royalty_check
  check (royalty_bps >= 0 and royalty_bps <= 3000);

comment on column public.marketplace_assets.royalty_bps is
  'Basis points (0-3000, i.e. up to 30%) this author collects on sales of listings DESCENDED from this one. Frozen at publication. Never charged on the author''s own sales.';

-- Frozen with the rest of the record. The freeze trigger is re-declared rather than
-- patched because its whole job is to enumerate what may not change, and a column
-- missing from that list is a column silently exempt from it.
create or replace function public.marketplace_assets_freeze()
returns trigger
language plpgsql
as $$
begin
  if new.id is distinct from old.id
     or new.kind is distinct from old.kind
     or new.root_id is distinct from old.root_id
     or new.parent_id is distinct from old.parent_id
     or new.version is distinct from old.version
     or new.author_id is distinct from old.author_id
     or new.author_username is distinct from old.author_username
     or new.origin_author_id is distinct from old.origin_author_id
     or new.origin_author_username is distinct from old.origin_author_username
     or new.payload is distinct from old.payload
     or new.published_at is distinct from old.published_at
     -- Raising a royalty after someone has already forked you rewrites a deal that
     -- was struck under the old terms. Publish a new version instead.
     or new.royalty_bps is distinct from old.royalty_bps
  then
    raise exception 'marketplace assets are immutable — publish a new version instead'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 2. The chain
-- ---------------------------------------------------------------------------------

/**
 * Who is owed a royalty on a sale of `p_asset_id`, and how much of it, in basis points.
 *
 * Ordered nearest-ancestor first, which is also the order the 30% budget is spent in.
 * `p_seller_id` is skipped wherever it appears upstream: the remainder is already theirs.
 *
 * security definer because it reads profiles the caller cannot: an upstream author's
 * payout wallet is not public, and the caller needs the SPLIT, not the directory.
 */
create or replace function public.marketplace_royalty_chain(
  p_asset_id uuid,
  p_seller_id uuid
)
returns table (
  recipient_id       uuid,
  recipient_username text,
  recipient_wallet   text,
  bps                integer,
  depth              integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cursor  uuid;
  v_row     record;
  v_spent   integer := 0;
  v_take    integer;
  v_depth   integer := 0;
  v_seen    uuid[] := array[]::uuid[];
  -- The ceiling on the TOTAL, and the guard that stops a pathological chain from
  -- walking forever (a cycle cannot exist through parent_id, but a very long lineage
  -- can, and neither the buyer's transaction nor this loop should be unbounded).
  c_max_bps   constant integer := 3000;
  c_max_hops  constant integer := 32;
  -- The buyer pays the rent for any recipient who has never held USDC, and each leg
  -- costs transaction bytes. Four is generous for a real remix chain and keeps the
  -- transaction comfortably inside Solana's size limit.
  c_max_legs  constant integer := 4;
  v_legs      integer := 0;
begin
  select a.parent_id into v_cursor from public.marketplace_assets a where a.id = p_asset_id;

  while v_cursor is not null and v_depth < c_max_hops and v_spent < c_max_bps and v_legs < c_max_legs loop
    v_depth := v_depth + 1;

    select a.parent_id,
           a.author_id,
           a.author_username,
           a.royalty_bps,
           -- The author's CURRENT payout address, falling back to the one snapshotted
           -- on that listing. Current first because it is the address they are actually
           -- using today, and because a free ancestor has no snapshot at all — the
           -- payout column is only required of a priced listing.
           coalesce(nullif(btrim(coalesce(pr.payout_wallet, '')), ''), nullif(btrim(a.seller_wallet), ''))
             as wallet
      into v_row
      from public.marketplace_assets a
      left join public.profiles pr on pr.id = a.author_id
     where a.id = v_cursor;

    exit when not found;

    if v_row.author_id is not null
       and v_row.royalty_bps > 0
       and v_row.author_id is distinct from p_seller_id
       and not (v_row.author_id = any (v_seen))
       -- A royalty with nowhere to send it is not collected: the share stays with the
       -- seller rather than being taken off a buyer and sent nowhere.
       and v_row.wallet is not null
       and length(v_row.wallet) between 32 and 44
    then
      v_take := least(v_row.royalty_bps, c_max_bps - v_spent);
      if v_take > 0 then
        v_spent := v_spent + v_take;
        v_legs := v_legs + 1;
        v_seen := v_seen || v_row.author_id;
        recipient_id := v_row.author_id;
        recipient_username := coalesce(v_row.author_username, '');
        recipient_wallet := v_row.wallet;
        bps := v_take;
        depth := v_depth;
        return next;
      end if;
    end if;

    v_cursor := v_row.parent_id;
  end loop;
end;
$$;

grant execute on function public.marketplace_royalty_chain(uuid, uuid) to authenticated;

comment on function public.marketplace_royalty_chain(uuid, uuid) is
  'Upstream authors owed a royalty on a sale of this asset, nearest first, deduped by author, seller excluded, wallet-less authors skipped, total capped at 3000 bps and at 4 legs.';

-- ---------------------------------------------------------------------------------
-- 3. The legs of one payment
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_order_payouts (
  id           uuid primary key default gen_random_uuid(),
  order_id     uuid not null references public.marketplace_orders (id) on delete cascade,
  -- 'seller' is the remainder; 'royalty' is an upstream claim.
  kind         text not null check (kind in ('seller', 'royalty')),
  -- Nulled (not cascaded) if the account goes away, exactly like marketplace_orders
  -- .seller_id: a settled payment is a fact about the past and must outlive a profile.
  recipient_id uuid references public.profiles (id) on delete set null,
  recipient_username text not null default '',
  -- The address the money actually goes to, snapshotted at quote time. A wallet that
  -- changes mid-checkout must not silently redirect a transaction already signed.
  recipient_wallet text not null,
  amount_usdc  numeric(12, 2) not null check (amount_usdc >= 0),
  -- 0 for the seller leg (it is a remainder, not a rate).
  bps          integer not null default 0 check (bps >= 0 and bps <= 3000),
  -- Position in the lineage: 1 = the immediate parent. 0 for the seller.
  depth        integer not null default 0,
  created_at   timestamptz not null default now()
);

create index if not exists marketplace_order_payouts_order_idx
  on public.marketplace_order_payouts (order_id);
create index if not exists marketplace_order_payouts_recipient_idx
  on public.marketplace_order_payouts (recipient_id, created_at desc);

alter table public.marketplace_order_payouts enable row level security;

-- Everyone with a stake in the payment can read it: the buyer (they are paying it),
-- and each recipient (it is their income). Nobody writes it directly — it is authored
-- by create_marketplace_order, for the same reason nobody may write an order.
drop policy if exists "Stakeholders read payouts" on public.marketplace_order_payouts;
create policy "Stakeholders read payouts"
  on public.marketplace_order_payouts for select to authenticated
  using (
    recipient_id = (select auth.uid())
    or exists (
      select 1 from public.marketplace_orders o
      where o.id = order_id
        and (select auth.uid()) in (o.buyer_id, o.seller_id)
    )
  );

grant select on table public.marketplace_order_payouts to authenticated;

comment on table public.marketplace_order_payouts is
  'One row per recipient of one order: the seller''s remainder plus each upstream royalty. Written server-side at quote time; the on-chain verifier checks every row before the order settles.';

-- ---------------------------------------------------------------------------------
-- 4. Quoting an order now quotes the whole split
-- ---------------------------------------------------------------------------------

-- Returns jsonb already (0087), so no drop is needed — but the shape GAINS a
-- `payouts` array, and the client reads it to build the transaction.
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
  end if;

  select coalesce(pr.username, v_asset.author_username) into v_seller
    from public.profiles pr where pr.id = v_asset.author_id;

  -- Ordered seller-first so the client builds the transaction the same way every time
  -- (and so a truncated display still shows the principal payment).
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'kind', p.kind,
             'wallet', p.recipient_wallet,
             'username', p.recipient_username,
             'amountUsdc', p.amount_usdc,
             'bps', p.bps,
             'depth', p.depth
           )
           order by case when p.kind = 'seller' then 0 else 1 end, p.depth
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

-- ---------------------------------------------------------------------------------
-- 5. Publishing carries the royalty
-- ---------------------------------------------------------------------------------

-- A new parameter means a new signature, which `create or replace` would leave sitting
-- BESIDE the old one — and PostgREST refuses to pick between overloads. Drop the
-- fourteen-parameter form (0104) first. The body below is that function unchanged
-- except for the royalty: re-stating it is the cost of adding an input, and stating it
-- wrongly is how a stale parameter list forks into a dead overload, so it is copied
-- rather than reconstructed.
drop function if exists public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid
);

create or replace function public.publish_marketplace_asset(
  p_kind          text,
  p_payload       jsonb,
  p_description   text default '',
  p_category      text default 'other',
  p_tags          jsonb default '[]'::jsonb,
  p_connectors    jsonb default '[]'::jsonb,
  p_parent_id     uuid default null,
  p_body          text default null,
  p_share_to_feed boolean default true,
  p_price_usdc    numeric default 0,
  p_seller_wallet text default null,
  p_media         jsonb default '[]'::jsonb,
  p_subcategory   text default '',
  p_source_post_id uuid default null,
  p_royalty_bps   integer default 0
)
returns table (
  asset_id     uuid,
  post_id      uuid,
  version      integer,
  root_id      uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid             uuid := (select auth.uid());
  v_username        text;
  v_payload         jsonb;
  v_preview         jsonb;
  v_id              uuid := gen_random_uuid();
  v_root            uuid;
  v_version         integer := 1;
  v_parent_kind     text;
  v_origin_id       uuid;
  v_origin_username text;
  v_post_id         uuid;
  v_published_at    timestamptz := now();
  v_price           numeric(12, 2) := round(greatest(coalesce(p_price_usdc, 0), 0), 2);
  v_wallet          text := btrim(coalesce(p_seller_wallet, ''));
  v_lineage         text;
  v_forked_from     text;
  v_feed_listed     boolean;
  v_fork_origin     text := '';
  -- CLAMPED, not rejected. A royalty is a slider in a dialog, and a client that sends
  -- 45% has a bug, not an attack; refusing the whole publish over it would throw away
  -- everything else the author filled in. The ceiling is what matters and it holds.
  v_royalty         integer := least(greatest(coalesce(p_royalty_bps, 0), 0), 3000);
begin
  if v_uid is null then
    raise exception 'sign in to publish' using errcode = '42501';
  end if;
  if p_kind not in ('widget', 'screen', 'workspace', 'bot', 'agent', 'theme') then
    raise exception 'unsupported asset kind %', p_kind using errcode = '22023';
  end if;
  if v_price > 100000 then
    raise exception 'price is too high' using errcode = '22023';
  end if;
  if v_price > 0 and (length(v_wallet) < 32 or length(v_wallet) > 44) then
    raise exception 'a paid listing needs a payout wallet' using errcode = '22023';
  end if;

  v_payload := public.sanitize_asset_payload(p_kind, p_payload);
  if v_payload is null then
    raise exception 'nothing to publish' using errcode = '22023';
  end if;

  select p.username into v_username from public.profiles p where p.id = v_uid;

  if p_parent_id is not null then
    select a.root_id, a.version, a.kind, a.origin_author_id, a.origin_author_username
      into v_root, v_version, v_parent_kind, v_origin_id, v_origin_username
      from public.marketplace_assets a
      where a.id = p_parent_id;
    if not found then
      raise exception 'unknown parent asset' using errcode = '23503';
    end if;
    if v_parent_kind is distinct from p_kind then
      raise exception 'a % cannot descend from a %', p_kind, v_parent_kind using errcode = '22023';
    end if;
    v_version := v_version + 1;
  elsif p_source_post_id is not null then
    select pp.profile_id, pr.username
      into v_origin_id, v_origin_username
      from public.profile_posts pp
      join public.profiles pr on pr.id = pp.profile_id
      where pp.id = p_source_post_id
        and pp.kind = p_kind
        and pp.profile_id <> v_uid;
  end if;

  v_root := coalesce(v_root, v_id);
  v_origin_id := coalesce(v_origin_id, v_uid);
  v_origin_username := coalesce(nullif(v_origin_username, ''), coalesce(v_username, ''));

  if p_kind = 'widget' then
    v_lineage := nullif(left(coalesce(v_payload -> 'lineage' ->> 'id', ''), 64), '');
    v_forked_from := nullif(left(coalesce(v_payload -> 'lineage' -> 'forkedFrom' ->> 'lineageId', ''), 64), '');
    v_fork_origin := left(coalesce(v_payload -> 'lineage' ->> 'originAuthorUsername', ''), 64);
  end if;

  if v_wallet <> '' then
    update public.profiles set payout_wallet = v_wallet where id = v_uid;
  end if;

  v_feed_listed := coalesce(p_share_to_feed, true)
    and p_kind not in ('bot', 'agent', 'theme');

  v_preview := case
    when v_price > 0 then public.asset_locked_preview(p_kind, v_payload)
    else public.asset_preview(p_kind, v_payload)
  end || jsonb_build_object('assetId', v_id, 'rootId', v_root)
     || case when v_price > 0 then jsonb_build_object('priceUsdc', v_price) else '{}'::jsonb end;

  insert into public.profile_posts (profile_id, body, kind, artifact, feed_listed)
    values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview, v_feed_listed)
    returning id into v_post_id;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet,
    lineage_id, forked_from_lineage_id, royalty_bps
  ) values (
    v_id, p_kind, v_root, p_parent_id, v_version,
    v_uid, coalesce(v_username, ''), v_origin_id, v_origin_username,
    left(coalesce(v_payload ->> 'title', ''), 120),
    left(coalesce(p_description, ''), 280),
    left(coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'other'), 24),
    left(coalesce(btrim(coalesce(p_subcategory, '')), ''), 40),
    public.asset_strings(p_tags, 8, 24),
    public.asset_strings(p_connectors, 20, 40),
    v_payload, public.sanitize_asset_media(p_media),
    v_post_id, v_published_at, v_price, v_wallet,
    v_lineage, v_forked_from, v_royalty
  );

  insert into public.marketplace_activity (
    kind, asset_id, lineage_id, actor_id, actor_username, title, kind_of,
    origin_username, origin_lineage_id
  ) values (
    case when v_forked_from is not null then 'forked' else 'published' end,
    v_id, v_lineage, v_uid, coalesce(v_username, ''),
    left(coalesce(v_payload ->> 'title', ''), 120), p_kind,
    case when v_forked_from is not null then v_fork_origin else '' end,
    v_forked_from
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid, integer
) to authenticated;

-- ---------------------------------------------------------------------------------
-- 6. What an author has earned from other people's remakes
-- ---------------------------------------------------------------------------------

-- Royalty income is invisible without this: it arrives in a wallet with no explanation
-- of which sale it came from, and the payout rows are only readable one order at a time.
create or replace function public.marketplace_royalties_earned()
returns table (
  order_id     uuid,
  asset_id     uuid,
  title        text,
  kind         text,
  amount_usdc  numeric,
  bps          integer,
  depth        integer,
  buyer_id     uuid,
  seller_username text,
  paid_at      timestamptz,
  tx_signature text
)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.asset_id, o.title, o.kind,
         p.amount_usdc, p.bps, p.depth,
         o.buyer_id,
         coalesce(sp.username, ''),
         o.paid_at, o.tx_signature
    from public.marketplace_order_payouts p
    join public.marketplace_orders o on o.id = p.order_id
    left join public.profiles sp on sp.id = o.seller_id
   where p.kind = 'royalty'
     and p.recipient_id = (select auth.uid())
     and o.status = 'paid'
   order by o.paid_at desc nulls last
   limit 200;
$$;

grant execute on function public.marketplace_royalties_earned() to authenticated;

comment on function public.marketplace_royalties_earned() is
  'Settled royalty income for the calling account: which sale, of whose listing, for how much, and the transaction that paid it.';

-- All-time total, separate from the list above because that one is capped at 200 rows
-- and a total summed from a capped list is a total that quietly becomes wrong.
create or replace function public.marketplace_royalties_total()
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(p.amount_usdc), 0)::numeric
    from public.marketplace_order_payouts p
    join public.marketplace_orders o on o.id = p.order_id
   where p.kind = 'royalty'
     and p.recipient_id = (select auth.uid())
     and o.status = 'paid';
$$;

grant execute on function public.marketplace_royalties_total() to authenticated;

-- ---------------------------------------------------------------------------------
-- 7. What a listing has EARNED is now less than what it sold for
-- ---------------------------------------------------------------------------------

-- `earned_usdc` was `sum(amount_usdc)` — the ORDER TOTAL. That was exactly right while
-- every sale paid one person, and it silently stopped being right the moment a sale
-- could owe a royalty: a 20 USDC sale of a remake that pays 3 USDC upstream earns its
-- seller 17, and a dashboard reporting 20 is overstating someone's income. Money
-- figures that are quietly wrong are worse than money figures that are missing.
--
-- So it reads the SELLER'S OWN LEG, falling back to the order total for orders quoted
-- before payout rows existed (where the seller was indeed owed all of it).
--
-- Dropped first because the row gains a column: `create or replace` cannot change a
-- function's return type, and RETURNS TABLE *is* the return type. Without the drop this
-- fails outright — or, worse on a remote that has drifted, leaves a second overload
-- PostgREST will never call.
drop function if exists public.marketplace_my_listings();

create or replace function public.marketplace_my_listings()
returns table (
  asset_id      uuid,
  kind          text,
  root_id       uuid,
  version       integer,
  title         text,
  category      text,
  price_usdc    numeric,
  seller_wallet text,
  install_count integer,
  unlisted      boolean,
  published_at  timestamptz,
  sales_count   integer,
  earned_usdc   numeric,
  -- What this listing's own terms take from other people's remakes of it. Frozen at
  -- publication; shown so an author can see the deal they actually offered.
  royalty_bps   integer
)
language sql
stable
security invoker
as $$
  select
    a.id,
    a.kind,
    a.root_id,
    a.version,
    a.title,
    a.category,
    a.price_usdc,
    a.seller_wallet,
    a.install_count,
    a.unlisted,
    a.published_at,
    coalesce(o.n, 0)::int,
    coalesce(o.total, 0)::numeric,
    a.royalty_bps
  from public.marketplace_assets a
  left join lateral (
    select
      count(*) as n,
      sum(
        coalesce(
          (
            select p.amount_usdc
              from public.marketplace_order_payouts p
             where p.order_id = x.id and p.kind = 'seller'
             limit 1
          ),
          x.amount_usdc
        )
      ) as total
    from public.marketplace_orders x
    where x.asset_id = a.id and x.status = 'paid'
  ) o on true
  where a.author_id = (select auth.uid())
  order by a.published_at desc
  limit 200
$$;

grant execute on function public.marketplace_my_listings() to authenticated;

comment on function public.marketplace_my_listings() is
  'The caller''s listings with what each has SOLD and what it actually EARNED them — the seller''s own payout leg, which is less than the sale price whenever the sale owed a royalty upstream.';
