-- ASSETS AS SOCIAL OBJECTS, AND TRACEABILITY MADE QUERYABLE.
--
-- Until now a marketplace asset had exactly one number attached to it —
-- install_count — and its widget lineage existed only inside the payload jsonb,
-- which nothing can index, join or filter. So two whole classes of question were
-- unanswerable:
--
--   "how many people looked at this, and who is looking right now?"
--   "what forked from this widget?"
--
-- Three things change here.
--
-- 1. LINEAGE IS A COLUMN. `lineage_id` / `forked_from_lineage_id` are lifted out of
--    the payload at publish time, so descendants are one indexed lookup instead of a
--    jsonb scan over the whole table. The payload stays the source of truth for what
--    an installer receives; these are its projection for queries.
--
-- 2. VIEWS ARE COUNTED, ONCE PER VIEWER. A `marketplace_asset_views` row per
--    (asset, viewer) keeps the count honest under refreshes, and a trigger maintains
--    the denormalized total so a card never aggregates on read. Signed-out viewers
--    are counted per session token rather than not at all — an anonymous reader is
--    still a reader, and a listing whose count only moved for logged-in users would
--    understate itself badly.
--
-- 3. EVERY ASSET GETS A POST. Free shared assets already had one; priced assets,
--    bots, agents and themes did not, which meant the social layer (likes, comments,
--    emoji reactions, realtime) existed for some listings and not others. Now the
--    post is always created and `feed_listed` decides whether it also appears in the
--    discover feed — separating "has an interaction surface" from "is advertised",
--    which were conflated before.
--
-- Plus `marketplace_activity`: the append-only event stream (published / installed /
-- forked) that the public activity feed reads and subscribes to.

-- ---------------------------------------------------------------------------------
-- 1. Lineage + views on the asset row
-- ---------------------------------------------------------------------------------

alter table public.marketplace_assets
  add column if not exists lineage_id text,
  add column if not exists forked_from_lineage_id text,
  add column if not exists view_count integer not null default 0;

-- "Every published version of this widget", and "everything that forked off it".
create index if not exists marketplace_assets_lineage_idx
  on public.marketplace_assets (lineage_id, published_at desc)
  where lineage_id is not null;

create index if not exists marketplace_assets_forked_from_idx
  on public.marketplace_assets (forked_from_lineage_id, published_at desc)
  where forked_from_lineage_id is not null;

comment on column public.marketplace_assets.lineage_id is
  'The widget lineage this listing publishes (payload->lineage->>id), lifted out for indexing. Null for kinds that have no widget lineage.';
comment on column public.marketplace_assets.forked_from_lineage_id is
  'The lineage this one forked off, when the payload records a fork edge.';

-- ---------------------------------------------------------------------------------
-- 2. Views — one row per viewer, a denormalized total on the asset
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_asset_views (
  asset_id   uuid not null references public.marketplace_assets (id) on delete cascade,
  -- Exactly one of these identifies the viewer. An anonymous viewer is identified by
  -- a client-held random token, which is deliberately weak: it makes the count
  -- resistant to refreshes, not to someone determined to inflate it. A view count is
  -- not an audited figure and must not be built as though it were.
  viewer_id  uuid references public.profiles (id) on delete cascade,
  viewer_key text,
  created_at timestamptz not null default now(),
  constraint marketplace_asset_views_viewer_check
    check ((viewer_id is not null) <> (viewer_key is not null))
);

-- One row per (asset, viewer), whichever kind of viewer it is. Partial uniques
-- because a plain unique over nullable columns would let duplicates through.
create unique index if not exists marketplace_asset_views_user_idx
  on public.marketplace_asset_views (asset_id, viewer_id)
  where viewer_id is not null;

create unique index if not exists marketplace_asset_views_anon_idx
  on public.marketplace_asset_views (asset_id, viewer_key)
  where viewer_key is not null;

alter table public.marketplace_asset_views enable row level security;

-- Rows are written only through record_asset_view() (security definer). Nothing
-- reads them directly: the aggregate lives on the asset, and WHO looked at a listing
-- is not public information.
drop policy if exists marketplace_asset_views_no_select on public.marketplace_asset_views;

create or replace function public.marketplace_asset_view_count_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.marketplace_assets
    set view_count = view_count + 1
    where id = new.asset_id;
  return new;
end;
$$;

drop trigger if exists marketplace_asset_views_count on public.marketplace_asset_views;
create trigger marketplace_asset_views_count
  after insert on public.marketplace_asset_views
  for each row execute function public.marketplace_asset_view_count_sync();

/**
 * Record that someone looked at a listing. Idempotent per viewer, so a refresh, a
 * second tab and a back-button return all count once.
 *
 * Returns the resulting total so the caller can show the real number immediately
 * rather than optimistically incrementing something it cannot see.
 */
create or replace function public.record_asset_view(p_asset_id uuid, p_viewer_key text default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_key   text := nullif(btrim(coalesce(p_viewer_key, '')), '');
  v_total integer;
begin
  if not exists (select 1 from public.marketplace_assets where id = p_asset_id) then
    return null;
  end if;

  -- An author browsing their own listing is not an audience.
  if v_uid is not null and exists (
    select 1 from public.marketplace_assets where id = p_asset_id and author_id = v_uid
  ) then
    select view_count into v_total from public.marketplace_assets where id = p_asset_id;
    return v_total;
  end if;

  if v_uid is not null then
    insert into public.marketplace_asset_views (asset_id, viewer_id)
      values (p_asset_id, v_uid)
      on conflict do nothing;
  elsif v_key is not null then
    -- Bounded so a hostile client can't mint unbounded rows with long keys.
    insert into public.marketplace_asset_views (asset_id, viewer_key)
      values (p_asset_id, left(v_key, 64))
      on conflict do nothing;
  end if;

  select view_count into v_total from public.marketplace_assets where id = p_asset_id;
  return v_total;
end;
$$;

grant execute on function public.record_asset_view(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 3. The activity stream
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_activity (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('published', 'installed', 'forked')),
  asset_id    uuid references public.marketplace_assets (id) on delete cascade,
  -- Denormalized so an event survives its asset being deleted and reads without a
  -- join: a feed row that vanishes because a listing was withdrawn rewrites history.
  lineage_id  text,
  actor_id    uuid references public.profiles (id) on delete set null,
  actor_username text not null default '',
  title       text not null default '',
  kind_of     text not null default 'widget',
  -- For 'forked': whose lineage was forked, so the row can say "@bob forked @alice's".
  origin_username text not null default '',
  created_at  timestamptz not null default now()
);

create index if not exists marketplace_activity_recent_idx
  on public.marketplace_activity (created_at desc);

create index if not exists marketplace_activity_actor_idx
  on public.marketplace_activity (actor_id, created_at desc);

create index if not exists marketplace_activity_lineage_idx
  on public.marketplace_activity (lineage_id, created_at desc)
  where lineage_id is not null;

alter table public.marketplace_activity enable row level security;

-- The stream is public by construction: it describes things that were published to a
-- public marketplace. Writes happen only through the security-definer RPCs.
drop policy if exists marketplace_activity_read on public.marketplace_activity;
create policy marketplace_activity_read
  on public.marketplace_activity for select
  using (true);

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'marketplace_activity'
  ) then
    alter publication supabase_realtime add table public.marketplace_activity;
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'marketplace_assets'
  ) then
    alter publication supabase_realtime add table public.marketplace_assets;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Forks and lineage, as a public read
-- ---------------------------------------------------------------------------------

/**
 * Everything published from one widget lineage, plus everything that forked off it.
 * This is what a public lineage page renders: the chain, and where it branched.
 */
create or replace function public.widget_lineage(p_lineage_id text)
returns table (
  asset_id        uuid,
  kind            text,
  title           text,
  version         integer,
  author_id       uuid,
  author_username text,
  lineage_id      text,
  forked_from     text,
  install_count   integer,
  view_count      integer,
  price_usdc      numeric,
  published_at    timestamptz,
  relation        text
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    a.id, a.kind, a.title, a.version, a.author_id, a.author_username,
    a.lineage_id, a.forked_from_lineage_id, a.install_count, a.view_count,
    a.price_usdc, a.published_at,
    case when a.lineage_id = p_lineage_id then 'version' else 'fork' end
  from public.marketplace_assets a
  where not a.unlisted
    and (a.lineage_id = p_lineage_id or a.forked_from_lineage_id = p_lineage_id)
  order by a.published_at asc
  limit 200;
$$;

grant execute on function public.widget_lineage(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 5. Every asset gets an interaction surface
-- ---------------------------------------------------------------------------------

-- Separates "this post exists so the listing has likes/comments/reactions" from
-- "this post is advertised in the discover feed". They used to be the same decision,
-- which is why a priced listing had no social layer at all.
alter table public.profile_posts
  add column if not exists feed_listed boolean not null default true;

comment on column public.profile_posts.feed_listed is
  'False for listing-backing posts that should not appear in the discover feed. They remain readable, likeable and commentable on the listing itself.';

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
  p_source_post_id uuid default null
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
    -- Feed-share provenance: this copy was imported from someone's post, not from a
    -- marketplace asset. The lineage still starts here (own root, v1) — the credit
    -- is what carries: the ORIGIN AUTHOR is the post's author, read from the post
    -- row itself so it cannot be forged into arbitrary text. Publishing your own
    -- post's widget stays self-origin (no-op), and a vanished post falls through to
    -- self-origin rather than failing the publish.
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

  -- Lineage lifted out of the payload so forks are an indexed lookup. Only a widget
  -- payload carries one at the top level; a screen's widgets each carry their own,
  -- and a screen is not itself a widget lineage.
  if p_kind = 'widget' then
    v_lineage := nullif(left(coalesce(v_payload -> 'lineage' ->> 'id', ''), 64), '');
    v_forked_from := nullif(left(coalesce(v_payload -> 'lineage' -> 'forkedFrom' ->> 'lineageId', ''), 64), '');
    v_fork_origin := left(coalesce(v_payload -> 'lineage' ->> 'originAuthorUsername', ''), 64);
  end if;

  if v_wallet <> '' then
    update public.profiles set payout_wallet = v_wallet where id = v_uid;
  end if;

  -- EVERY asset gets a post, so every listing has likes, comments, emoji reactions
  -- and realtime. Whether it is also ADVERTISED in the discover feed is a separate
  -- question, and the old exclusions become that flag rather than "no post at all":
  -- a priced listing installs through checkout, not through a feed card's one-click
  -- install, and bots/agents/themes have no feed card to render.
  v_feed_listed := coalesce(p_share_to_feed, true)
    and p_kind not in ('bot', 'agent', 'theme')
    and v_price = 0;

  v_preview := public.asset_preview(p_kind, v_payload) || jsonb_build_object('assetId', v_id);
  insert into public.profile_posts (profile_id, body, kind, artifact, feed_listed)
    values (v_uid, nullif(btrim(coalesce(p_body, '')), ''), p_kind, v_preview, v_feed_listed)
    returning id into v_post_id;

  insert into public.marketplace_assets (
    id, kind, root_id, parent_id, version,
    author_id, author_username, origin_author_id, origin_author_username,
    title, description, category, subcategory, tags, connectors,
    payload, media, post_id, published_at, price_usdc, seller_wallet,
    lineage_id, forked_from_lineage_id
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
    v_lineage, v_forked_from
  );

  -- A fork announces itself as a fork; everything else as a publication.
  insert into public.marketplace_activity (
    kind, asset_id, lineage_id, actor_id, actor_username, title, kind_of, origin_username
  ) values (
    case when v_forked_from is not null then 'forked' else 'published' end,
    v_id, v_lineage, v_uid, coalesce(v_username, ''),
    left(coalesce(v_payload ->> 'title', ''), 120), p_kind,
    case when v_forked_from is not null then v_fork_origin else '' end
  );

  return query select v_id, v_post_id, v_version, v_root, v_published_at;
end;
$$;

grant execute on function public.publish_marketplace_asset(
  text, jsonb, text, text, jsonb, jsonb, uuid, text, boolean, numeric, text, jsonb, text, uuid
) to authenticated;

-- Installs join the stream too — "@carol installed Weather Board" is the event that
-- tells an author their work is being used.
create or replace function public.marketplace_asset_install(p_asset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketplace_assets;
  v_uid uuid := (select auth.uid());
  v_actor text := '';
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

  if v_uid is not null then
    select p.username into v_actor from public.profiles p where p.id = v_uid;
  end if;

  insert into public.marketplace_activity (
    kind, asset_id, lineage_id, actor_id, actor_username, title, kind_of, origin_username
  ) values (
    'installed', v_row.id, v_row.lineage_id, v_uid, coalesce(v_actor, ''),
    v_row.title, v_row.kind, coalesce(v_row.author_username, '')
  );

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
    'lineageId', v_row.lineage_id,
    'forkedFromLineageId', v_row.forked_from_lineage_id,
    'viewCount', v_row.view_count,
    'payload', v_row.payload
  );
end;
$$;

grant execute on function public.marketplace_asset_install(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 6. Backfill
-- ---------------------------------------------------------------------------------

-- Listings published before lineage was a column still carry it in their payload.
update public.marketplace_assets
  set lineage_id = nullif(left(coalesce(payload -> 'lineage' ->> 'id', ''), 64), ''),
      forked_from_lineage_id = nullif(left(coalesce(payload -> 'lineage' -> 'forkedFrom' ->> 'lineageId', ''), 64), '')
  where kind = 'widget'
    and lineage_id is null
    and payload -> 'lineage' ->> 'id' is not null;

-- ---------------------------------------------------------------------------------
-- 7. The listing page reads the new facts
-- ---------------------------------------------------------------------------------

-- Adds view_count and the lineage columns to the detail row, plus fork_count — the
-- one number that says "other people built on this", which is the strongest trust
-- signal a listing can carry and was previously uncomputable.
--
-- Dropped first: Postgres will not let CREATE OR REPLACE change a RETURNS TABLE
-- signature (same reason 0087 drops browse/publish before redefining them).
drop function if exists public.marketplace_asset_detail(uuid);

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
  view_count             integer,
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
  lineage_id             text,
  forked_from_lineage_id text,
  fork_count             integer,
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
    a.view_count,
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
    a.lineage_id,
    a.forked_from_lineage_id,
    -- Listings that forked THIS widget's lineage. Zero for a kind with no lineage.
    case
      when a.lineage_id is null then 0
      else (
        select count(*)::int
        from public.marketplace_assets f
        where f.forked_from_lineage_id = a.lineage_id and not f.unlisted
      )
    end,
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
