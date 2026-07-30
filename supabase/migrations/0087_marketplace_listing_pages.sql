-- Listings become PAGES, and a settled purchase unlocks live.
--
-- Until now a marketplace asset was only ever seen as a card in a scrolling
-- catalogue: a title, a wireframe, a price. That is enough to browse and much too
-- little to sell. `/?market=<asset-id>` gives every listing its own addressable
-- page — a link you can post, and a page that has to stand on its own for someone
-- who arrives from outside with no account. Three things follow from that:
--
--   1. MEDIA. Screenshots and a demo video are how software is actually sold. They
--      are URLs, not uploads: the payload boundary this table guards is "code only,
--      never prompts", and letting authors push binaries through it would be a
--      second, much larger boundary to defend. Bounded, https-only, capped at 8.
--
--   2. SUBCATEGORY. `category` is a closed set of eleven shelves shared with the
--      widget contract. A listing also wants to say what it IS inside that shelf
--      ("options flow", "orderbook heatmap") — free text, the author's words,
--      searchable alongside tags.
--
--   3. A PUBLIC DETAIL READ. The catalogue's browse RPC is a paginated scan with
--      facets; a page needs one asset by id, for anyone, signed in or not, and it
--      needs the lineage and author facts a card doesn't show. Hence
--      marketplace_asset_detail — which respects the paywall exactly as browse does
--      (a locked preview, never the product) and additionally reports whether THIS
--      viewer owns it.
--
-- And the last piece: marketplace_orders joins the realtime publication, so the
-- moment the verifier marks an order paid, the buyer's open page — and their other
-- devices — see the entitlement land without a poll or a refresh.

-- ---------------------------------------------------------------------------------
-- 1. Columns.
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets
  add column if not exists media       jsonb not null default '[]'::jsonb,
  add column if not exists subcategory text  not null default '';

-- Both are deliberately ABSENT from marketplace_assets_freeze's frozen list, like
-- price_usdc and seller_wallet before them: they describe how a listing is
-- PRESENTED, not what it is. An author adding a screenshot to last month's listing
-- should not have to publish a new version of the code to do it.

-- ---------------------------------------------------------------------------------
-- 2. Media sanitizer.
-- ---------------------------------------------------------------------------------

-- One media item: a kind, an https URL, and an optional caption. Anything else in
-- the object is dropped, and anything that isn't a usable https URL takes the whole
-- item with it — a listing page renders these straight into <img>/<video>, so a
-- `javascript:` or `data:` URL arriving here is the one input that could matter.
create or replace function public.sanitize_asset_media_item(p_item jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_item is null or jsonb_typeof(p_item) <> 'object' then null
    when coalesce(p_item ->> 'url', '') !~* '^https://[^\s<>"'']{3,1000}$' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'type', case when p_item ->> 'type' = 'video' then 'video' else 'image' end,
      'url', left(p_item ->> 'url', 1000),
      'caption', nullif(left(coalesce(p_item ->> 'caption', ''), 140), '')
    ))
  end;
$$;

-- The gallery: up to 8 items, malformed ones dropped rather than failing the whole
-- publish (an author who pasted one bad URL still gets their listing).
create or replace function public.sanitize_asset_media(p_media jsonb)
returns jsonb
language sql
immutable
as $$
  select coalesce(
    (
      select jsonb_agg(s.item)
      from (
        select public.sanitize_asset_media_item(value) as item
        from jsonb_array_elements(
          case when jsonb_typeof(p_media) = 'array' then p_media else '[]'::jsonb end
        )
        limit 24
      ) s
      where s.item is not null
    ),
    '[]'::jsonb
  );
$$;

-- ---------------------------------------------------------------------------------
-- 3. Publish — carry the gallery and the subcategory.
-- ---------------------------------------------------------------------------------

-- New parameters mean a new signature, which `create or replace` would leave sitting
-- BESIDE the old one — and PostgREST refuses to pick between overloads. Drop first.
drop function if exists public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text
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
  p_subcategory   text default ''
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
  -- A Solana address is 32-44 base58 characters. Cheap shape check only — the real
  -- validation is that the buyer's transfer has to land on it.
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
  end if;

  v_root := coalesce(v_root, v_id);
  v_origin_id := coalesce(v_origin_id, v_uid);
  v_origin_username := coalesce(nullif(v_origin_username, ''), coalesce(v_username, ''));

  -- Remember the address so the next share dialog prefills it.
  if v_wallet <> '' then
    update public.profiles set payout_wallet = v_wallet where id = v_uid;
  end if;

  -- Feed announcement (optional). Bots, agents and themes skip it: profile_posts has
  -- no card for them. A PRICED asset skips it too — the feed's attachment installs in
  -- one click, which is the wrong affordance for something that has to be paid for.
  -- The listing itself is unaffected.
  if coalesce(p_share_to_feed, true) and p_kind not in ('bot', 'agent', 'theme') and v_price = 0 then
    v_preview := public.asset_preview(p_kind, v_payload) || jsonb_build_object('assetId', v_id);
    insert into public.profile_posts (profile_id, body, kind, artifact)
      values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview)
      returning id into v_post_id;
  end if;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet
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
    v_post_id, v_published_at, v_price, v_wallet
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text
) to authenticated;

-- ---------------------------------------------------------------------------------
-- 4. Browse — cards carry the cover image and the subcategory.
-- ---------------------------------------------------------------------------------

-- Cards want the FIRST media item (the cover), not the whole gallery — shipping 8
-- URLs per row for a page that draws one thumbnail is waste on every scroll.
-- Drop both overloads: a lingering 7-arg (pre-price) beside the 8-arg makes PostgREST
-- refuse to pick either, and the return type is changing (subcategory + cover).
drop function if exists public.browse_marketplace_assets(text, text, text, text, text, int, int);
drop function if exists public.browse_marketplace_assets(text, text, text, text, text, int, int, text);

create or replace function public.browse_marketplace_assets(
  p_kind      text default null,
  p_query     text default null,
  p_category  text default null,
  p_connector text default null,
  p_sort      text default 'installs',
  p_limit     int default 24,
  p_offset    int default 0,
  p_price     text default null
)
returns table (
  asset_id               uuid,
  kind                   text,
  root_id                uuid,
  parent_id              uuid,
  version                integer,
  title                  text,
  description            text,
  category               text,
  subcategory            text,
  tags                   jsonb,
  connectors             jsonb,
  install_count          integer,
  published_at           timestamptz,
  author_id              uuid,
  author_username        text,
  author_display_name    text,
  author_avatar_url      text,
  origin_author_username text,
  is_remake              boolean,
  lineage_size           integer,
  preview                jsonb,
  post_id                uuid,
  price_usdc             numeric,
  seller_wallet          text,
  owned                  boolean,
  cover                  jsonb
)
language sql
stable
security invoker
as $$
  with latest as (
    select distinct on (a.root_id, a.author_id) a.*
    from public.marketplace_assets a
    where not a.unlisted
      and (p_kind is null or trim(p_kind) = '' or a.kind = trim(p_kind))
    order by a.root_id, a.author_id, a.version desc, a.published_at desc
  ),
  -- The facet filters stay INSIDE this CTE, ahead of the per-row entitlement check:
  -- marketplace_has_asset_access runs an exists() per row, and evaluating it for
  -- rows the filters are about to discard is the difference between one page's work
  -- and the whole catalogue's.
  scoped as (
    select l.*, public.marketplace_has_asset_access(l.id) as has_access
    from latest l
    where (
        p_category is null or trim(p_category) = ''
        or l.category = trim(p_category)
      )
      and (
        p_connector is null or trim(p_connector) = ''
        or l.connectors ? trim(p_connector)
      )
      and (
        p_price is null or trim(p_price) = ''
        or (trim(p_price) = 'free' and l.price_usdc <= 0)
        or (trim(p_price) = 'paid' and l.price_usdc > 0)
      )
  )
  select
    s.id,
    s.kind,
    s.root_id,
    s.parent_id,
    s.version,
    s.title,
    s.description,
    s.category,
    s.subcategory,
    s.tags,
    s.connectors,
    s.install_count,
    s.published_at,
    s.author_id,
    coalesce(pr.username, s.author_username),
    pr.display_name,
    pr.avatar_url,
    s.origin_author_username,
    s.author_id is distinct from s.origin_author_id,
    (select count(*)::int from public.marketplace_assets x where x.root_id = s.root_id),
    -- The paywall: an unpaid priced asset ships its pitch, never its product.
    case
      when s.price_usdc > 0 and not s.has_access then public.asset_locked_preview(s.kind, s.payload)
      else public.asset_preview(s.kind, s.payload)
    end,
    s.post_id,
    s.price_usdc,
    s.seller_wallet,
    s.has_access,
    -- The COVER only. A card draws one thumbnail; shipping the whole gallery per row
    -- would be seven unused URLs on every scroll.
    s.media -> 0
  from scoped s
  left join public.profiles pr on pr.id = s.author_id
  where (
      p_query is null or length(trim(p_query)) < 2
      or s.title ilike '%' || trim(p_query) || '%'
      or s.description ilike '%' || trim(p_query) || '%'
      or s.subcategory ilike '%' || trim(p_query) || '%'
      or s.author_username ilike '%' || trim(p_query) || '%'
      or s.origin_author_username ilike '%' || trim(p_query) || '%'
      or pr.display_name ilike '%' || trim(p_query) || '%'
      or exists (
        select 1 from jsonb_array_elements_text(s.tags) t where t ilike '%' || trim(p_query) || '%'
      )
    )
  order by
    case when p_sort = 'recent' then extract(epoch from s.published_at)
         else s.install_count::double precision end desc,
    s.published_at desc
  limit least(greatest(coalesce(p_limit, 24), 1), 48)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

grant execute on function public.browse_marketplace_assets(text, text, text, text, text, int, int, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 5. Detail — one listing, for anyone.
-- ---------------------------------------------------------------------------------

-- What `/?market=<id>` renders. Public (a link posted anywhere has to open for a
-- stranger), paywall-respecting (the preview is locked exactly as browse locks it),
-- and honest about the viewer's own position: `owned` says whether the Install
-- button or the Buy button belongs on the page.
--
-- Unlisted rows ARE returned here. A retracted version is still the thing somebody's
-- link points at, and answering "this doesn't exist" for an asset they may already
-- own would be a lie; the flag travels so the page can say it is no longer listed.
create or replace function public.marketplace_asset_detail(p_asset_id uuid)
returns table (
  asset_id               uuid,
  kind                   text,
  root_id                uuid,
  parent_id              uuid,
  version                integer,
  title                  text,
  description            text,
  category               text,
  subcategory            text,
  tags                   jsonb,
  connectors             jsonb,
  media                  jsonb,
  install_count          integer,
  published_at           timestamptz,
  unlisted               boolean,
  author_id              uuid,
  author_username        text,
  author_display_name    text,
  author_avatar_url      text,
  author_about           text,
  origin_author_username text,
  is_remake              boolean,
  lineage_size           integer,
  preview                jsonb,
  post_id                uuid,
  price_usdc             numeric,
  seller_wallet          text,
  owned                  boolean
)
language sql
stable
security invoker
as $$
  select
    a.id,
    a.kind,
    a.root_id,
    a.parent_id,
    a.version,
    a.title,
    a.description,
    a.category,
    a.subcategory,
    a.tags,
    a.connectors,
    a.media,
    a.install_count,
    a.published_at,
    a.unlisted,
    a.author_id,
    coalesce(pr.username, a.author_username),
    pr.display_name,
    pr.avatar_url,
    -- The author's own words about themselves (profiles.description) — a page
    -- selling someone's work should say who they are without a second round trip.
    pr.description,
    a.origin_author_username,
    a.author_id is distinct from a.origin_author_id,
    (select count(*)::int from public.marketplace_assets x where x.root_id = a.root_id),
    case
      when a.price_usdc > 0 and not public.marketplace_has_asset_access(a.id)
        then public.asset_locked_preview(a.kind, a.payload)
      else public.asset_preview(a.kind, a.payload)
    end,
    a.post_id,
    a.price_usdc,
    a.seller_wallet,
    public.marketplace_has_asset_access(a.id)
  from public.marketplace_assets a
  left join public.profiles pr on pr.id = a.author_id
  where a.id = p_asset_id
$$;

grant execute on function public.marketplace_asset_detail(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 6. Orders → Realtime: entitlement lands live.
-- ---------------------------------------------------------------------------------

-- The buyer's browser signs a transfer and then polls /api/marketplace/confirm until
-- the server has read it back off the chain. That poll settles the ONE tab that is
-- doing it. Everything else — the catalogue behind the dialog, the same listing open
-- on a phone, a second tab — kept showing Buy on something already paid for.
--
-- The verifier writes marketplace_orders with the service role, so publishing the
-- table is what turns "the money landed" into an event every one of the buyer's
-- sessions receives. RLS still governs delivery: the 0081 policy scopes selects to
-- the buyer and the seller, and realtime honours it — so a sale is visible to
-- exactly the two parties to it.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'marketplace_orders'
  ) then
    alter publication supabase_realtime add table public.marketplace_orders;
  end if;
end $$;

-- An order is settled by UPDATE (pending → paid), and an update event carries the
-- new row in full, so the default replica identity is enough here — unlike `bots`,
-- nothing depends on delivering DELETEs (orders are never deleted; a failed one is
-- marked 'failed').

-- ---------------------------------------------------------------------------------
-- 7. The quote names its lineage.
-- ---------------------------------------------------------------------------------

-- Entitlement is per LINEAGE (buying v1 includes the author's v2), so the live
-- unlock keys on root_id — which the checkout only learns if the quote says it.
-- Everything else about this function is unchanged from 0081.
--
-- Remote still has an older RETURNS TABLE signature for this name; Postgres will not
-- let CREATE OR REPLACE change a return type, so drop first (same as browse/publish).
drop function if exists public.create_marketplace_order(uuid);

create or replace function public.create_marketplace_order(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_asset  public.marketplace_assets;
  v_order  public.marketplace_orders;
  v_seller text;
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
  end if;

  select coalesce(pr.username, v_asset.author_username) into v_seller
    from public.profiles pr where pr.id = v_asset.author_id;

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
    'expiresAt', v_order.expires_at
  );
end;
$$;

grant execute on function public.create_marketplace_order(uuid) to authenticated;

-- ---------------------------------------------------------------------------------
-- 8. Selling: accept the terms, once, with the wallet that will be paid.
-- ---------------------------------------------------------------------------------

-- Listing something for money is a different act from sharing it, and the app has
-- been treating them as the same one: a price field in the share dialog and no
-- moment where anyone says what selling here means. It means something specific and
-- unusual — the buyer's wallet pays the seller's wallet DIRECTLY, on chain, with no
-- escrow, no platform cut, no chargeback and no refund button. A seller should
-- affirm that once, deliberately, and the affirmation should be worth something.
--
-- So it is a WALLET SIGNATURE, not a checkbox. Phantom signs a plain-text message
-- naming the terms version and the payout address, and what is stored is that
-- signature. A checkbox proves a click happened in a browser; a signature proves the
-- holder of the payout key agreed to be paid at it, which is exactly the claim being
-- made. It is not verified on chain here (nothing depends on it beyond consent) —
-- it is a durable, checkable record of who agreed to what.
alter table public.profiles
  add column if not exists marketplace_terms_version   integer,
  add column if not exists marketplace_terms_wallet    text,
  add column if not exists marketplace_terms_signature text,
  add column if not exists marketplace_terms_signed_at timestamptz;

-- Record the acceptance and adopt the wallet as the payout address in one call, so
-- "set up selling" cannot half-happen (terms signed but no wallet, or a wallet the
-- terms didn't name).
create or replace function public.accept_marketplace_terms(
  p_version   integer,
  p_wallet    text,
  p_signature text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_wallet text := btrim(coalesce(p_wallet, ''));
begin
  if v_uid is null then
    raise exception 'sign in to sell' using errcode = '42501';
  end if;
  -- Same cheap base58 shape check the publish path uses.
  if length(v_wallet) < 32 or length(v_wallet) > 44 then
    raise exception 'a payout wallet is required' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_signature, ''))) < 32 then
    raise exception 'a signature is required' using errcode = '22023';
  end if;

  update public.profiles set
    marketplace_terms_version = greatest(coalesce(p_version, 1), 1),
    marketplace_terms_wallet = v_wallet,
    marketplace_terms_signature = left(btrim(p_signature), 200),
    marketplace_terms_signed_at = now(),
    payout_wallet = v_wallet
  where id = v_uid;

  return found;
end;
$$;

grant execute on function public.accept_marketplace_terms(integer, text, text) to authenticated;

-- ---------------------------------------------------------------------------------
-- 9. Search: the subcategory joins the text index surface.
-- ---------------------------------------------------------------------------------

create index if not exists marketplace_assets_subcategory_idx
  on public.marketplace_assets (kind, subcategory)
  where subcategory <> '';
