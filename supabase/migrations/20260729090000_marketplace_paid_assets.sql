-- The PAID marketplace: a published asset may carry a USDC price, and installing a
-- priced asset requires a settled on-chain payment from the buyer to the author.
--
-- Money never touches this app. A sale is a direct SPL-token transfer on Solana from
-- the buyer's wallet to the AUTHOR's wallet — there is no escrow, no platform
-- custody, and no platform cut. What lives here is the bookkeeping either side needs
-- to trust the result:
--
--   marketplace_assets.price_usdc     what this version costs (0 = free, the default)
--   marketplace_assets.seller_wallet  the address the buyer pays, snapshotted at publish
--   marketplace_orders                one row per purchase attempt, keyed by its
--                                     on-chain signature once it settles
--
-- ENTITLEMENT rule (marketplace_has_asset_access): you may install a priced asset if
-- you are its author, or you have a settled order for ANY version of the same lineage
-- BY THE SAME AUTHOR. Buying v1 therefore includes that author's v2 — updates are
-- free to people who already paid — while somebody else's remake of the same root is
-- a separate product with its own price, exactly as the lineage model already says.
--
-- The paywall is real, not cosmetic: the browse RPC hands out a LOCKED preview for
-- assets the viewer has not bought (a widget's code, an agent's instructions and a
-- bot's parameters are the product, so they never ship in a catalogue card), and the
-- install RPC refuses the runnable payload with a `payment_required` answer instead
-- of returning it.
--
-- Orders are opened by create_marketplace_order (which reads the price server-side,
-- so a client can never name its own) and settled by the server after it verifies the
-- transaction against a Solana RPC — see server/api/marketplace/confirm.post.ts.
--
-- This migration also completes the shareable set. AGENT becomes the fifth kind, on
-- the same lineage and the same privacy discipline as bots (the declarative harness
-- travels; the author's connections, memory and unattended-trading consent never
-- do), and THEME becomes the sixth — folding the older shared_themes registry into
-- the one catalogue so a theme can carry a price, a version history and a remake
-- chain like everything else. Existing shared themes are backfilled at the bottom,
-- so nothing anyone already published disappears.

-- ---------------------------------------------------------------------------------
-- 1. Where an author gets paid.
-- ---------------------------------------------------------------------------------

-- Remembered across publishes so the share dialog can prefill it (connect Phantom
-- once). The per-asset snapshot below is what buyers actually pay — changing this
-- later never redirects money already listed against an old address.
alter table public.profiles
  add column if not exists payout_wallet text;

alter table public.marketplace_assets
  add column if not exists price_usdc numeric(12, 2) not null default 0,
  add column if not exists seller_wallet text not null default '';

alter table public.marketplace_assets drop constraint if exists marketplace_assets_price_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_price_check
  check (price_usdc >= 0 and price_usdc <= 100000);

-- A priced asset without an address to pay is unsellable; the publish path refuses
-- it, and this keeps a direct insert honest.
alter table public.marketplace_assets drop constraint if exists marketplace_assets_paid_wallet_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_paid_wallet_check
  check (price_usdc = 0 or length(btrim(seller_wallet)) >= 32);

create index if not exists marketplace_assets_price_idx
  on public.marketplace_assets (kind, price_usdc);

-- price_usdc and seller_wallet are deliberately ABSENT from the freeze trigger's
-- list: an author may reprice or repoint their own listing. Everything that
-- describes what the asset IS stays immutable.

-- ---------------------------------------------------------------------------------
-- 2. Agents and themes become publishable kinds.
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets drop constraint if exists marketplace_assets_kind_check;
alter table public.marketplace_assets
  add constraint marketplace_assets_kind_check
  check (kind in ('widget', 'screen', 'workspace', 'bot', 'agent', 'theme'));

-- A theme is one appearance snapshot: colours, fonts, radius, density. There is no
-- code in it and nothing account-specific, so the sanitizer's job is only to bound
-- it (a 64 KB cap on the look) and to keep the browsable SWATCH — four colours the
-- card paints — separate from the look itself, which is what a locked preview cuts.
create or replace function public.sanitize_theme_payload(p_theme jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_theme is null or jsonb_typeof(p_theme -> 'prefs') <> 'object' then null
    when length(p_theme -> 'prefs' #>> '{}') > 65536 then null
    else jsonb_strip_nulls(jsonb_build_object(
      'kind', 'theme',
      'title', left(coalesce(p_theme ->> 'title', ''), 120),
      'swatch', public.asset_strings(p_theme -> 'swatch', 4, 64),
      'prefs', p_theme -> 'prefs'
    ))
  end;
$$;

-- What a published agent carries: the harness that DESCRIBES the agent (model,
-- instructions, skills, tool families, cadence) and nothing that belongs to the
-- author's account. Dropped by never being read:
--
--   dbConnectionId / brokerConnectionId   the author's stored cloud credentials
--   unattendedTrading / maxOrdersPerRun   consent to trade without a human — the
--                                         installer must give that themselves
--   memory                                lives in agent-memory docs, not the spec
create or replace function public.sanitize_agent_payload(p_agent jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_agent is null then null
    when coalesce(btrim(coalesce(p_agent ->> 'instructions', '')), '') = ''
      and jsonb_typeof(p_agent -> 'harnesses') is distinct from 'array' then null
    else jsonb_strip_nulls(jsonb_build_object(
      'kind', 'agent',
      'title', left(coalesce(p_agent ->> 'title', ''), 120),
      'icon', nullif(left(coalesce(p_agent ->> 'icon', ''), 48), ''),
      'accent', nullif(left(coalesce(p_agent ->> 'accent', ''), 9), ''),
      'model', nullif(left(coalesce(p_agent ->> 'model', ''), 40), ''),
      'instructions', left(coalesce(p_agent ->> 'instructions', ''), 8000),
      'cadence', left(coalesce(nullif(btrim(coalesce(p_agent ->> 'cadence', '')), ''), 'manual'), 12),
      'skills', public.asset_strings(p_agent -> 'skills', 20, 40),
      'grants', public.asset_strings(p_agent -> 'grants', 20, 24),
      'harnesses', public.asset_strings(p_agent -> 'harnesses', 12, 24),
      'notes', case
        when jsonb_typeof(p_agent -> 'notes') = 'object' then p_agent -> 'notes'
        else null
      end
    ))
  end;
$$;

create or replace function public.sanitize_asset_payload(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then public.sanitize_widget_artifact(p_payload)
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.sanitize_screen_payload(p_payload)
    when p_kind = 'bot' then public.sanitize_bot_payload(p_payload)
    when p_kind = 'agent' then public.sanitize_agent_payload(p_payload)
    when p_kind = 'theme' then public.sanitize_theme_payload(p_payload)
    when p_kind = 'workspace' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'workspace',
      'title', left(coalesce(p_payload ->> 'title', ''), 120),
      'icon', nullif(left(coalesce(p_payload ->> 'icon', ''), 4), ''),
      'screens', coalesce(
        (
          select jsonb_agg(public.sanitize_screen_payload(s.d))
          from (
            select value as d
            from jsonb_array_elements(
              case when jsonb_typeof(p_payload -> 'screens') = 'array' then p_payload -> 'screens' else '[]'::jsonb end
            )
            limit 24
          ) s
        ),
        '[]'::jsonb
      )
    ))
    else null
  end;
$$;

create or replace function public.asset_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then p_payload
    when p_kind = 'bot' then p_payload
    when p_kind = 'agent' then p_payload
    when p_kind = 'theme' then p_payload
    when p_kind = 'screen' then jsonb_build_object('kind', 'screen') || public.asset_screen_preview(p_payload)
    when p_kind = 'workspace' then jsonb_build_object(
      'kind', 'workspace',
      'title', coalesce(p_payload ->> 'title', ''),
      'icon', p_payload ->> 'icon',
      'screenCount', jsonb_array_length(coalesce(p_payload -> 'screens', '[]'::jsonb)),
      'screens', coalesce(
        (
          select jsonb_agg(public.asset_screen_preview(s.d))
          from (
            select value as d
            from jsonb_array_elements(coalesce(p_payload -> 'screens', '[]'::jsonb))
            limit 24
          ) s
        ),
        '[]'::jsonb
      )
    )
    else null
  end;
$$;

-- ---------------------------------------------------------------------------------
-- 3. Locked previews — the paywall at the catalogue boundary.
-- ---------------------------------------------------------------------------------

-- A card for an unpaid, priced asset shows the PITCH, never the product:
--
--   widget     title only — its code (which the card would otherwise run live) is cut
--   agent      model / skills / grants / cadence — instructions and notes are cut
--   bot        processor / source / cadence — params and signal payload are cut
--   theme      the four-colour swatch — the look itself is cut
--   screen     the layout wireframe, which already carries no code (unchanged)
--   workspace  the same, per screen (unchanged)
--
-- `locked` rides along so the client can render the paywall state instead of an
-- accidentally-empty card.
create or replace function public.asset_locked_preview(p_kind text, p_payload jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_payload is null then null
    when p_kind = 'widget' then jsonb_build_object(
      'kind', 'widget',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'activeVersionId', '',
      'versionCount', coalesce((p_payload ->> 'versionCount')::int, 0),
      'versions', '[]'::jsonb
    )
    when p_kind = 'agent' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'agent',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'icon', p_payload ->> 'icon',
      'accent', p_payload ->> 'accent',
      'model', p_payload ->> 'model',
      'cadence', coalesce(p_payload ->> 'cadence', 'manual'),
      'skills', coalesce(p_payload -> 'skills', '[]'::jsonb),
      'grants', coalesce(p_payload -> 'grants', '[]'::jsonb),
      'harnesses', coalesce(p_payload -> 'harnesses', '[]'::jsonb),
      'instructions', ''
    ))
    when p_kind = 'bot' then jsonb_strip_nulls(jsonb_build_object(
      'kind', 'bot',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'processor', coalesce(p_payload ->> 'processor', ''),
      'source', coalesce(p_payload -> 'source', '{}'::jsonb),
      'params', '{}'::jsonb,
      'signal', jsonb_build_object('topic', coalesce(p_payload #>> '{signal,topic}', 'alert')),
      'schedule', coalesce(p_payload ->> 'schedule', '15m'),
      'delivery', coalesce(p_payload -> 'delivery', '[]'::jsonb)
    ))
    when p_kind = 'theme' then jsonb_build_object(
      'kind', 'theme',
      'locked', true,
      'title', coalesce(p_payload ->> 'title', ''),
      'swatch', coalesce(p_payload -> 'swatch', '[]'::jsonb)
    )
    else public.asset_preview(p_kind, p_payload) || jsonb_build_object('locked', true)
  end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Orders.
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_orders (
  id            uuid primary key default gen_random_uuid(),
  asset_id      uuid not null references public.marketplace_assets (id) on delete cascade,
  -- Denormalized so the entitlement check and the sales rollup never need the join.
  root_id       uuid not null,
  kind          text not null,
  title         text not null default '',
  -- The author being paid. Nulled (not cascaded) if the account goes away, so a
  -- buyer's entitlement outlives the seller's profile.
  seller_id     uuid references public.profiles (id) on delete set null,
  seller_wallet text not null,
  buyer_id      uuid not null references public.profiles (id) on delete cascade,
  amount_usdc   numeric(12, 2) not null check (amount_usdc > 0),
  currency      text not null default 'USDC',
  chain         text not null default 'solana',
  status        text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'expired')),
  -- The settling transaction. Unique across the table: one signature can never pay
  -- for two orders, which is the replay defence the verifier leans on.
  tx_signature  text unique,
  failure       text,
  created_at    timestamptz not null default now(),
  paid_at       timestamptz,
  expires_at    timestamptz not null default now() + interval '1 hour'
);

create index if not exists marketplace_orders_buyer_idx
  on public.marketplace_orders (buyer_id, created_at desc);
create index if not exists marketplace_orders_seller_idx
  on public.marketplace_orders (seller_id, created_at desc);
create index if not exists marketplace_orders_access_idx
  on public.marketplace_orders (buyer_id, status, root_id);
create index if not exists marketplace_orders_asset_idx
  on public.marketplace_orders (asset_id, status);

alter table public.marketplace_orders enable row level security;

-- Both sides of a sale can read it; nobody writes it directly. Orders are opened by
-- create_marketplace_order (security definer, prices read server-side) and settled by
-- the verify endpoint with the service role — a client that could mark its own order
-- paid would be the whole paywall.
drop policy if exists "Buyers read their own orders" on public.marketplace_orders;
create policy "Buyers read their own orders"
  on public.marketplace_orders for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));

grant select on table public.marketplace_orders to authenticated;

-- ---------------------------------------------------------------------------------
-- 5. Entitlement.
-- ---------------------------------------------------------------------------------

-- Free assets are open to everyone. A priced one opens for its author, and for
-- anyone holding a settled order against the same lineage FROM THE SAME AUTHOR —
-- so the author's later versions come included, and another creator's remake does
-- not. security definer because the caller cannot read other people's orders.
create or replace function public.marketplace_has_asset_access(p_asset_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.marketplace_assets a
    where a.id = p_asset_id
      and (
        a.price_usdc <= 0
        or (a.author_id is not null and a.author_id = (select auth.uid()))
        or exists (
          select 1
          from public.marketplace_orders o
          join public.marketplace_assets b on b.id = o.asset_id
          where o.buyer_id = (select auth.uid())
            and o.status = 'paid'
            and b.root_id = a.root_id
            and b.author_id is not null
            and b.author_id = a.author_id
        )
      )
  );
$$;

grant execute on function public.marketplace_has_asset_access(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 6. Publish — carry the price and the payout address.
-- ---------------------------------------------------------------------------------

-- New parameters mean a new signature, which `create or replace` would leave sitting
-- BESIDE the old one — and PostgREST refuses to pick between overloads. Drop first.
drop function if exists public.publish_marketplace_asset(text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean);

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
  p_seller_wallet text default null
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
    title, description, category, tags, connectors,
    payload, post_id, published_at, price_usdc, seller_wallet
  ) values (
    v_id, p_kind, v_root, p_parent_id, v_version,
    v_uid, coalesce(v_username, ''), v_origin_id, v_origin_username,
    left(coalesce(v_payload ->> 'title', ''), 120),
    left(coalesce(p_description, ''), 280),
    left(coalesce(nullif(btrim(coalesce(p_category, '')), ''), 'other'), 24),
    public.asset_strings(p_tags, 8, 24),
    public.asset_strings(p_connectors, 20, 40),
    v_payload, v_post_id, v_published_at, v_price, v_wallet
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------------
-- 7. Browse — price facets, ownership, and locked previews.
-- ---------------------------------------------------------------------------------

drop function if exists public.browse_marketplace_assets(text, text, text, text, text, int, int);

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
  owned                  boolean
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
    s.has_access
  from scoped s
  left join public.profiles pr on pr.id = s.author_id
  where (
      p_query is null or length(trim(p_query)) < 2
      or s.title ilike '%' || trim(p_query) || '%'
      or s.description ilike '%' || trim(p_query) || '%'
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

grant execute on function public.browse_marketplace_assets(text, text, text, text, text, int, int, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 8. Install — refuse the payload when it hasn't been paid for.
-- ---------------------------------------------------------------------------------

-- Unchanged for free assets. For a priced one without entitlement it returns the
-- checkout facts instead of the payload — and does NOT count an install, because
-- nothing was installed.
create or replace function public.marketplace_asset_install(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketplace_assets;
begin
  select * into v_row from public.marketplace_assets where id = p_asset_id and not unlisted;
  if not found then
    return null;
  end if;

  if v_row.price_usdc > 0 and not public.marketplace_has_asset_access(p_asset_id) then
    return jsonb_build_object(
      'error', 'payment_required',
      'assetId', v_row.id,
      'kind', v_row.kind,
      'title', v_row.title,
      'priceUsdc', v_row.price_usdc,
      'sellerWallet', v_row.seller_wallet,
      'authorUsername', v_row.author_username
    );
  end if;

  update public.marketplace_assets
    set install_count = install_count + 1
    where id = p_asset_id
    returning * into v_row;

  if v_row.post_id is not null then
    update public.profile_posts set install_count = install_count + 1 where id = v_row.post_id;
  end if;

  return jsonb_build_object(
    'assetId', v_row.id,
    'kind', v_row.kind,
    'rootId', v_row.root_id,
    'parentId', v_row.parent_id,
    'version', v_row.version,
    'authorId', v_row.author_id,
    'authorUsername', v_row.author_username,
    'originAuthorUsername', v_row.origin_author_username,
    'title', v_row.title,
    'description', v_row.description,
    'category', v_row.category,
    'tags', v_row.tags,
    'connectors', v_row.connectors,
    'publishedAt', v_row.published_at,
    'priceUsdc', v_row.price_usdc,
    'payload', v_row.payload
  );
end;
$$;

grant execute on function public.marketplace_asset_install(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 9. Opening an order.
-- ---------------------------------------------------------------------------------

-- The client says WHICH asset, never what it costs: the amount and the payee come
-- from the row. An unsettled order for the same asset is reused rather than
-- duplicated, so re-opening checkout after a closed tab resumes the same order (and
-- the same memo the buyer's wallet will stamp on-chain).
-- Returns jsonb rather than a record: every field this hands back (status, title,
-- kind, amount_usdc …) is also a column of the tables it reads, and RETURNS TABLE
-- output names shadow those columns inside PL/pgSQL.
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
-- 10. Seller + buyer ledgers.
-- ---------------------------------------------------------------------------------

-- One row per listing the caller authored (their latest version per lineage), with
-- what it has earned. This is the "what am I selling and how is it doing" view.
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
  earned_usdc   numeric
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
    coalesce(o.total, 0)::numeric
  from public.marketplace_assets a
  left join lateral (
    select count(*) as n, sum(amount_usdc) as total
    from public.marketplace_orders x
    where x.asset_id = a.id and x.status = 'paid'
  ) o on true
  where a.author_id = (select auth.uid())
  order by a.published_at desc
  limit 200
$$;

grant execute on function public.marketplace_my_listings() to authenticated;

-- Everything the caller has bought, newest first — the receipts view, and what the
-- catalogue reads to mark a card as already owned across lineages.
create or replace function public.marketplace_my_purchases()
returns table (
  order_id     uuid,
  asset_id     uuid,
  root_id      uuid,
  kind         text,
  title        text,
  amount_usdc  numeric,
  status       text,
  tx_signature text,
  seller_name  text,
  created_at   timestamptz,
  paid_at      timestamptz
)
language sql
stable
security invoker
as $$
  select
    o.id,
    o.asset_id,
    o.root_id,
    o.kind,
    o.title,
    o.amount_usdc,
    o.status,
    o.tx_signature,
    coalesce(pr.username, ''),
    o.created_at,
    o.paid_at
  from public.marketplace_orders o
  left join public.profiles pr on pr.id = o.seller_id
  where o.buyer_id = (select auth.uid())
    and o.status in ('paid', 'pending')
  order by o.created_at desc
  limit 200
$$;

grant execute on function public.marketplace_my_purchases() to authenticated;

-- ---------------------------------------------------------------------------------
-- 11. Backfill — every theme already shared becomes v1 of its own lineage.
-- ---------------------------------------------------------------------------------

-- Themes were published to shared_themes (0037) before the catalogue could hold
-- them. Fold each one in as an original, keeping its author, description and
-- install count, so moving theme sharing onto the marketplace loses nothing and the
-- Themes tab isn't empty on day one. Free, by definition: nobody agreed to a price
-- when they shared these.
--
-- The swatch is left out here on purpose: it is a client-side projection of the
-- look, and a backfilled card simply falls back to reading the prefs it carries
-- (which are unlocked, since the price is 0).
insert into public.marketplace_assets (
  id, kind, root_id, parent_id, version,
  author_id, author_username, origin_author_id, origin_author_username,
  title, description, category, tags, connectors,
  payload, install_count, post_id, published_at, price_usdc, seller_wallet
)
select
  g.new_id, 'theme', g.new_id, null, 1,
  s.profile_id, coalesce(pr.username, ''), s.profile_id, coalesce(pr.username, ''),
  left(s.name, 120),
  left(coalesce(s.description, ''), 280),
  'other', '[]'::jsonb, '[]'::jsonb,
  jsonb_build_object('kind', 'theme', 'title', left(s.name, 120), 'prefs', s.prefs),
  coalesce(s.install_count, 0),
  null,
  s.created_at,
  0, ''
from public.shared_themes s
join public.profiles pr on pr.id = s.profile_id
cross join lateral (select gen_random_uuid() as new_id) g
where jsonb_typeof(s.prefs) = 'object'
  and not exists (
    select 1 from public.marketplace_assets a
    where a.kind = 'theme'
      and a.author_id = s.profile_id
      and a.title = left(s.name, 120)
  );
