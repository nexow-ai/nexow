-- WIDGET STORE — the shared catalogue, installs and ratings behind the store.
--
-- The phone app turns its Templates tab into a store: shelves, search, cards with a
-- big picture, the author, how many people installed it and its rating, a detail page,
-- "Try" and "Install". The web will show the same store later, so everything a card
-- needs is answered HERE, once, rather than assembled by each client:
--
--   * the CATALOGUE stays `widget_templates` (0136) over ordinary `marketplace_assets`
--     rows — no second table of templates. `widget_store_catalogue()` reads the two
--     together with the counters a card shows, and nothing else: never `payload`
--     (0137 keeps the product out of a client's reach; "Try" runs the public preview
--     `marketplace_asset_detail` already serves).
--   * INSTALLS are the ones `marketplace_asset_install` already records, one row per
--     (asset, installer) (0067). A template is republished as a new version — a new
--     asset id under the same `root_id` — so the store counts PEOPLE across every
--     version of the listing, not the install_count of whichever version is current
--     (which restarts at zero on every republish).
--   * RATINGS are new: one 1–5 score per (listing, account), keyed by the listing's
--     `root_id` for the same reason — a republish must not wipe a template's rating.
--
-- Who may rate: a signed-in account that installed some version of the listing, and
-- is not its author. Rating something you never installed is a drive-by; rating your
-- own work is a vote for yourself. Writes go through `rate_marketplace_asset` only.
--
-- Additive: nothing existing changes shape, so this is not deploy-order sensitive —
-- the phone app falls back to the plain registry read when the function is missing.

-- ---------------------------------------------------------------------------------
-- 1. Ratings
-- ---------------------------------------------------------------------------------

create table if not exists public.marketplace_asset_ratings (
  -- The listing's lineage root (marketplace_assets.root_id): stable across versions.
  root_id     uuid not null,
  rater_id    uuid not null references public.profiles (id) on delete cascade,
  stars       smallint not null check (stars between 1 and 5),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (root_id, rater_id)
);

comment on table public.marketplace_asset_ratings is
  'One 1-5 rating per (listing root, account). Written only by rate_marketplace_asset(); a rater reads their own rows, everyone reads the aggregate in marketplace_rating_stats.';

alter table public.marketplace_asset_ratings enable row level security;

-- Who rated what is a behavioural trail, like who installed what (0067): a rater sees
-- their own ratings, the aggregate is public.
drop policy if exists "Raters read their own ratings" on public.marketplace_asset_ratings;
create policy "Raters read their own ratings"
  on public.marketplace_asset_ratings for select
  using ((select auth.uid()) = rater_id);

revoke all on table public.marketplace_asset_ratings from anon, authenticated;
grant select on table public.marketplace_asset_ratings to authenticated;
grant select, insert, update, delete on table public.marketplace_asset_ratings to service_role;

create index if not exists marketplace_asset_ratings_rater_idx
  on public.marketplace_asset_ratings (rater_id);

-- The aggregate a card shows, maintained by trigger so a catalogue read never scans
-- the ratings themselves.
create table if not exists public.marketplace_rating_stats (
  root_id       uuid primary key,
  rating_count  integer not null default 0 check (rating_count >= 0),
  rating_sum    integer not null default 0 check (rating_sum >= 0),
  updated_at    timestamptz not null default now()
);

comment on table public.marketplace_rating_stats is
  'Per listing root: how many accounts rated it and the sum of their stars (average = sum / count). Maintained by trigger from marketplace_asset_ratings; public read.';

alter table public.marketplace_rating_stats enable row level security;

drop policy if exists "Rating stats are public" on public.marketplace_rating_stats;
create policy "Rating stats are public"
  on public.marketplace_rating_stats for select
  using (true);

revoke all on table public.marketplace_rating_stats from anon, authenticated;
grant select on table public.marketplace_rating_stats to anon, authenticated;
grant select, insert, update, delete on table public.marketplace_rating_stats to service_role;

create or replace function public.marketplace_rating_stats_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_root uuid := coalesce(new.root_id, old.root_id);
  v_count_delta integer := 0;
  v_sum_delta integer := 0;
begin
  if tg_op = 'INSERT' then
    v_count_delta := 1;
    v_sum_delta := new.stars;
  elsif tg_op = 'UPDATE' then
    v_sum_delta := new.stars - old.stars;
  elsif tg_op = 'DELETE' then
    v_count_delta := -1;
    v_sum_delta := -old.stars;
  end if;

  insert into public.marketplace_rating_stats as s (root_id, rating_count, rating_sum)
    values (v_root, greatest(v_count_delta, 0), greatest(v_sum_delta, 0))
  on conflict (root_id) do update
    set rating_count = greatest(s.rating_count + v_count_delta, 0),
        rating_sum   = greatest(s.rating_sum + v_sum_delta, 0),
        updated_at   = now();
  return null;
end;
$$;

revoke execute on function public.marketplace_rating_stats_sync() from public, anon, authenticated;

drop trigger if exists marketplace_asset_ratings_stats on public.marketplace_asset_ratings;
create trigger marketplace_asset_ratings_stats
  after insert or update of stars or delete on public.marketplace_asset_ratings
  for each row execute function public.marketplace_rating_stats_sync();

-- ---------------------------------------------------------------------------------
-- 2. Rating a listing
-- ---------------------------------------------------------------------------------

/**
 * Rate a listing (any version of it) 1–5, or take a rating back with `p_stars` null.
 *
 * Refuses (42501) a signed-out caller, the listing's author, and an account that
 * never installed any version of it. Answers the listing's aggregate after the write
 * and the caller's own score, so the client redraws without a second read.
 */
create or replace function public.rate_marketplace_asset(p_asset_id uuid, p_stars integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_root uuid;
  v_author uuid;
  v_count integer;
  v_sum integer;
begin
  if v_uid is null then
    raise exception 'Sign in to rate' using errcode = '42501';
  end if;
  if p_stars is not null and (p_stars < 1 or p_stars > 5) then
    raise exception 'A rating is 1 to 5 stars' using errcode = '22023';
  end if;

  select a.root_id, a.author_id into v_root, v_author
    from public.marketplace_assets a
   where a.id = p_asset_id;
  if v_root is null then
    raise exception 'Listing not found' using errcode = 'P0002';
  end if;
  if v_author = v_uid then
    raise exception 'You cannot rate your own listing' using errcode = '42501';
  end if;
  if not exists (
    select 1
      from public.marketplace_asset_installs i
      join public.marketplace_assets x on x.id = i.asset_id
     where i.installer_id = v_uid
       and x.root_id = v_root
  ) then
    raise exception 'Install it before rating it' using errcode = '42501';
  end if;

  if p_stars is null then
    delete from public.marketplace_asset_ratings
     where root_id = v_root and rater_id = v_uid;
  else
    insert into public.marketplace_asset_ratings (root_id, rater_id, stars)
      values (v_root, v_uid, p_stars::smallint)
    on conflict (root_id, rater_id) do update
      set stars = excluded.stars,
          updated_at = now();
  end if;

  select s.rating_count, s.rating_sum into v_count, v_sum
    from public.marketplace_rating_stats s
   where s.root_id = v_root;

  return jsonb_build_object(
    'rootId', v_root,
    'ratingCount', coalesce(v_count, 0),
    'ratingAverage', case when coalesce(v_count, 0) > 0
      then round(v_sum::numeric / v_count, 2) else null end,
    'myRating', p_stars
  );
end;
$$;

revoke execute on function public.rate_marketplace_asset(uuid, integer) from public, anon;
grant execute on function public.rate_marketplace_asset(uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------
-- 3. The store's catalogue
-- ---------------------------------------------------------------------------------

/**
 * Every enabled template with what a store card and its page show: the listing's
 * presentation columns, its author, how many accounts installed any version of it,
 * its rating, and — for a signed-in caller — whether they installed it and their
 * own rating. Registry order (`sort`, then slug), like the plain registry read.
 *
 * Security definer because the installer count reads `marketplace_asset_installs`,
 * which a client may only read for its own rows; what leaves is a count. Never
 * `payload`.
 */
create or replace function public.widget_store_catalogue()
returns table (
  slug               text,
  asset_id           uuid,
  root_id            uuid,
  version            integer,
  sort               integer,
  starter            boolean,
  kind               text,
  title              text,
  description        text,
  category           text,
  subcategory        text,
  tags               jsonb,
  connectors         jsonb,
  media              jsonb,
  price_usdc         numeric,
  published_at       timestamptz,
  author_id          uuid,
  author_username    text,
  author_display_name text,
  author_avatar_url  text,
  install_count      integer,
  rating_count       integer,
  rating_average     numeric,
  installed          boolean,
  my_rating          integer
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.slug,
    t.asset_id,
    t.root_id,
    t.version,
    t.sort,
    t.starter,
    a.kind,
    a.title,
    a.description,
    a.category,
    a.subcategory,
    a.tags,
    a.connectors,
    a.media,
    a.price_usdc,
    a.published_at,
    a.author_id,
    coalesce(pr.username, a.author_username),
    pr.display_name,
    pr.avatar_url,
    coalesce((
      select count(distinct i.installer_id)::int
        from public.marketplace_asset_installs i
        join public.marketplace_assets x on x.id = i.asset_id
       where x.root_id = t.root_id
    ), 0),
    coalesce(s.rating_count, 0),
    case when coalesce(s.rating_count, 0) > 0
      then round(s.rating_sum::numeric / s.rating_count, 2) end,
    case when auth.uid() is null then false else exists (
      select 1
        from public.marketplace_asset_installs i
        join public.marketplace_assets x on x.id = i.asset_id
       where i.installer_id = auth.uid()
         and x.root_id = t.root_id
    ) end,
    (select r.stars::int
       from public.marketplace_asset_ratings r
      where r.root_id = t.root_id
        and r.rater_id = auth.uid())
  from public.widget_templates t
  join public.marketplace_assets a on a.id = t.asset_id
  left join public.profiles pr on pr.id = a.author_id
  left join public.marketplace_rating_stats s on s.root_id = t.root_id
  where t.enabled
  order by t.sort, t.slug
$$;

comment on function public.widget_store_catalogue() is
  'The widget store: every enabled widget_templates row with its listing''s presentation columns, author, installer count across versions, rating aggregate, and the caller''s own install/rating. Never the payload.';

grant execute on function public.widget_store_catalogue() to anon, authenticated, service_role;
