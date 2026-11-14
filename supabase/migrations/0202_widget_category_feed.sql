-- 0202 — Widget categories: one vocabulary, filterable in the community feed.
--
-- Discover narrows to "Only widgets" and to the category a widget was filed under when
-- it was published (free to the community feed, or paid to the marketplace). Until now
-- the feed had no category argument, and categories outside the catalogue's eleven
-- slugs (starter templates' `games`, `weather`, …) could never be found under a chip.
--
--   1. public.widget_category(text) — any stored category → one catalogue slug.
--      MIRRORS normalizeWidgetCategory() in app/codegen/metaContract.ts; the static
--      test test/server/widgetCategoryMigration.test.ts fails if the two drift.
--   2. community_feed gains p_category (appended, default null) — same body as 0197
--      otherwise. The old 7-argument signature is DROPPED first: leaving it beside the
--      new one makes PostgREST refuse every call that names fewer arguments (PGRST203).
--   3. An index for "newest widgets in a category".
--   4. marketplace_assets: widget listings are stored under a catalogue slug (insert
--      trigger), and the rows already there are folded once. `category` is not in
--      marketplace_assets_freeze's list (0137), so the backfill is allowed.
--
-- Existing profile_posts artifacts are NOT rewritten: 0104's freeze trigger forbids it,
-- and the feed reads them through widget_category() instead.

-- ---------------------------------------------------------------------------------
-- 1. The vocabulary
-- ---------------------------------------------------------------------------------

create or replace function public.widget_category(p_raw text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    -- The catalogue's own slugs.
    when v in ('trading', 'markets', 'news', 'analytics', 'monitoring', 'productivity',
               'data', 'social', 'utilities', 'fun', 'other') then v
    -- Legacy slugs (starter templates, seeded listings) → the nearest catalogue slug.
    when v = 'games' then 'fun'
    when v = 'game' then 'fun'
    when v = 'sport' then 'fun'
    when v = 'sports' then 'fun'
    when v = 'weather' then 'data'
    when v = 'weather-world' then 'data'
    when v = 'science' then 'data'
    when v = 'reference' then 'data'
    when v = 'money' then 'markets'
    when v = 'economy' then 'markets'
    when v = 'finance' then 'markets'
    when v = 'crypto' then 'markets'
    when v = 'habits-health' then 'productivity'
    when v = 'journal' then 'productivity'
    when v = 'learning' then 'productivity'
    when v = 'tools' then 'utilities'
    when v = 'utility' then 'utilities'
    else 'other'
  end
  from (select lower(btrim(coalesce(p_raw, ''))) as v) as raw
$$;

-- community_feed is SECURITY INVOKER: every role that reads the feed calls this
-- (0198 is what happens when a reader loses a helper).
grant execute on function public.widget_category(text) to anon, authenticated, service_role;

comment on function public.widget_category(text) is
  'Any stored widget category (legacy slugs included) → one of the catalogue''s eleven slugs. Mirrors normalizeWidgetCategory() in app/codegen/metaContract.ts.';

-- ---------------------------------------------------------------------------------
-- 2. community_feed + p_category
-- ---------------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null,
  p_tag        text default null,
  p_friend_tag text default null,
  p_category   text default null
)
returns table (
  id                   uuid,
  profile_id           uuid,
  body                 text,
  kind                 text,
  artifact             jsonb,
  visibility           text,
  created_at           timestamptz,
  updated_at           timestamptz,
  like_count           integer,
  comment_count        integer,
  install_count        integer,
  view_count           integer,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  liked_by_viewer      boolean,
  following_author     boolean,
  media                jsonb,
  reaction_counts      jsonb,
  reaction_total       integer,
  counts_rev           bigint
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    case
      when p.kind = 'widget' then public.sanitize_widget_artifact(p.artifact)
      else p.artifact
    end as artifact,
    p.visibility,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
    p.view_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    exists (
      select 1 from public.profile_post_likes l
      where l.post_id = p.id and l.profile_id = (select auth.uid())
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = (select auth.uid()) and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media,
    p.reaction_counts,
    p.reaction_total,
    p.counts_rev
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    -- Listing-backing posts that exist only to carry likes/comments/reactions stay
    -- out of the shelf. They remain readable, likeable and commentable in place.
    and p.feed_listed
    and (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
    -- A category is a WIDGET's: only widget posts are filed under one. Read through
    -- widget_category() so posts stored with a legacy slug land under their chip.
    and (
      p_category is null
      or (p.kind = 'widget' and public.widget_category(p.artifact->>'category') = p_category)
    )
    and (
      p_media_type is null
      or exists (
        select 1 from public.profile_post_media m
        where m.post_id = p.id and m.media_type = p_media_type
      )
    )
    and (
      public.hashtag_pattern(p_tag) is null
      or p.body ~* public.hashtag_pattern(p_tag)
    )
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
    and (
      p_mode is distinct from 'friends'
      or exists (
        select 1 from public.profile_friends fr
        where (select auth.uid()) in (fr.profile_a, fr.profile_b)
          and p.profile_id in (fr.profile_a, fr.profile_b)
          and p.profile_id <> (select auth.uid())
      )
    )
    and (
      p_friend_tag is null
      or exists (
        select 1 from public.profile_friend_tags ft
        where ft.owner_id = (select auth.uid())
          and ft.friend_id = p.profile_id
          and ft.tag = p_friend_tag
      )
    )
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 3. Newest widgets in a category
-- ---------------------------------------------------------------------------------

create index if not exists profile_posts_widget_category_idx
  on public.profile_posts (public.widget_category(artifact->>'category'), created_at desc)
  where kind = 'widget';

-- ---------------------------------------------------------------------------------
-- 4. Marketplace listings under a catalogue slug
-- ---------------------------------------------------------------------------------

create or replace function public.marketplace_assets_widget_category()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind = 'widget' then
    new.category := public.widget_category(new.category);
  end if;
  return new;
end;
$$;

drop trigger if exists marketplace_assets_20_widget_category on public.marketplace_assets;
create trigger marketplace_assets_20_widget_category
  before insert on public.marketplace_assets
  for each row execute function public.marketplace_assets_widget_category();

update public.marketplace_assets
set category = public.widget_category(category)
where kind = 'widget'
  and category is distinct from public.widget_category(category);
