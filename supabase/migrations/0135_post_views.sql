-- Post views — the counter community posts were missing.
--
-- Marketplace listings have counted views since 0103. Posts counted likes,
-- comments and installs but never reach, so an author had no idea whether a post
-- was read by three people or three hundred. This is 0103's design applied to
-- profile_posts, deliberately and not a second invention:
--
--   1. ONE ROW PER VIEWER, and the aggregate denormalized onto the post. A signed-in
--      viewer is their profile id; an anonymous one is a client-held random token.
--      That token is weak on purpose — it makes the count survive a refresh, not a
--      determined inflater. A view count is not an audited figure.
--   2. NOBODY READS THE ROWS. RLS is on with no policy at all: who looked at a post
--      is not public information. The only writer is record_post_view().
--   3. VIEWS ARE OPENS, not impressions. The client calls this when a post is opened
--      (permalink, post modal, focus panel), never while scrolling a feed — the same
--      line the marketplace draws between a catalogue card and a listing page.
--   4. AN ASSET VIEW IS ALSO A POST VIEW. Every listing has a backing profile_posts
--      row, and opening a listing-backed post hands off to the marketplace page, so
--      without §5 those posts would sit at zero forever.
--
-- §6-8 re-issue the three post-returning RPCs to carry the new column. They are
-- dropped and recreated (a returns-table change cannot be `create or replace`d) and
-- their bodies are copied verbatim from the latest definition — 0116 for
-- community_feed, 0078 for search_posts and profile_activity.

-- ---------------------------------------------------------------------------------
-- 1. The denormalized total
-- ---------------------------------------------------------------------------------

alter table public.profile_posts
  add column if not exists view_count integer not null default 0;

comment on column public.profile_posts.view_count is
  'Distinct viewers who have opened this post. Maintained by profile_post_views.';

-- ---------------------------------------------------------------------------------
-- 2. One row per viewer
-- ---------------------------------------------------------------------------------

create table if not exists public.profile_post_views (
  post_id    uuid not null references public.profile_posts (id) on delete cascade,
  -- Exactly one of these identifies the viewer, same shape as marketplace_asset_views.
  viewer_id  uuid references public.profiles (id) on delete cascade,
  viewer_key text,
  created_at timestamptz not null default now(),
  constraint profile_post_views_viewer_check
    check ((viewer_id is not null) <> (viewer_key is not null))
);

-- Partial uniques because a plain unique over nullable columns lets duplicates through.
create unique index if not exists profile_post_views_user_idx
  on public.profile_post_views (post_id, viewer_id)
  where viewer_id is not null;

create unique index if not exists profile_post_views_anon_idx
  on public.profile_post_views (post_id, viewer_key)
  where viewer_key is not null;

alter table public.profile_post_views enable row level security;

-- No policies, deliberately: with RLS on and nothing granted, anon and authenticated
-- can neither read nor write these rows. record_post_view() is security definer and
-- is the only way in. The aggregate on the post is the public surface.

-- ---------------------------------------------------------------------------------
-- 3. The counter
--
-- security definer because profile_posts' UPDATE policy is owner-only AND inside a
-- one-hour edit window (0020) — the same reason bump_post_like_count (0013) is.
-- ---------------------------------------------------------------------------------

create or replace function public.profile_post_view_count_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profile_posts
    set view_count = view_count + 1
    where id = new.post_id;
  return new;
end;
$$;

drop trigger if exists profile_post_views_count on public.profile_post_views;
create trigger profile_post_views_count
  after insert on public.profile_post_views
  for each row execute function public.profile_post_view_count_sync();

-- ---------------------------------------------------------------------------------
-- 4. Recording a view
-- ---------------------------------------------------------------------------------

/**
 * Record that someone opened a post. Idempotent per viewer, so a refresh, a second
 * tab and a back-button return all count once.
 *
 * Returns the resulting total so the caller can show the real number immediately
 * rather than optimistically incrementing something it cannot see.
 */
create or replace function public.record_post_view(p_post_id uuid, p_viewer_key text default null)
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
  if not exists (select 1 from public.profile_posts where id = p_post_id) then
    return null;
  end if;

  -- An author rereading their own post is not an audience.
  if v_uid is not null and exists (
    select 1 from public.profile_posts where id = p_post_id and profile_id = v_uid
  ) then
    select view_count into v_total from public.profile_posts where id = p_post_id;
    return v_total;
  end if;

  if v_uid is not null then
    insert into public.profile_post_views (post_id, viewer_id)
      values (p_post_id, v_uid)
      on conflict do nothing;
  elsif v_key is not null then
    -- Bounded so a hostile client can't mint unbounded rows with long keys.
    insert into public.profile_post_views (post_id, viewer_key)
      values (p_post_id, left(v_key, 64))
      on conflict do nothing;
  end if;

  select view_count into v_total from public.profile_posts where id = p_post_id;
  return v_total;
end;
$$;

grant execute on function public.record_post_view(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 5. A listing view counts on the listing's post too
--
-- Same (uuid, text) signature as 0103, so this genuinely replaces it rather than
-- adding an overload. Body is 0103's, plus the backing-post bump.
-- ---------------------------------------------------------------------------------

create or replace function public.record_asset_view(p_asset_id uuid, p_viewer_key text default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_key     text := nullif(btrim(coalesce(p_viewer_key, '')), '');
  v_post_id uuid;
  v_total   integer;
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

  -- The listing IS a post (0103 §5). Opening it from the feed hands off to the
  -- listing page, so this is the only place a listing-backed post can earn a view.
  select post_id into v_post_id from public.marketplace_assets where id = p_asset_id;
  if v_post_id is not null then
    perform public.record_post_view(v_post_id, p_viewer_key);
  end if;

  select view_count into v_total from public.marketplace_assets where id = p_asset_id;
  return v_total;
end;
$$;

grant execute on function public.record_asset_view(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 6. community_feed — 0116's body, plus view_count
-- ---------------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null,
  p_tag        text default null,
  p_friend_tag text default null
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
  media                jsonb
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
    ) as media
  from public.profile_posts p
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    -- Listing-backing posts that exist only to carry likes/comments/reactions stay
    -- out of the shelf. They remain readable, likeable and commentable in place.
    and p.feed_listed
    and (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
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

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 7. search_posts — 0078's body, plus view_count (results stay community_feed-shaped)
-- ---------------------------------------------------------------------------------

drop function if exists public.search_posts(text, integer);

create function public.search_posts(
  p_query text,
  p_limit integer default 20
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
  media                jsonb
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with params as (
    select
      btrim(regexp_replace(coalesce(p_query, ''), '[,()%_*\\]', ' ', 'g')) as q,
      auth.uid() as viewer_id,
      least(greatest(coalesce(p_limit, 20), 1), 50) as lim
  ),
  match as (
    select p.q, p.viewer_id, p.lim
    from params p
    where char_length(p.q) >= 2
  )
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
      where l.post_id = p.id and l.profile_id = m.viewer_id
    ) as liked_by_viewer,
    exists (
      select 1 from public.profile_follows f
      where f.follower_id = m.viewer_id and f.following_id = p.profile_id
    ) as following_author,
    coalesce(
      (
        select jsonb_agg(to_jsonb(pm) order by pm.position)
        from public.profile_post_media pm
        where pm.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from match m
  join public.profile_posts p on p.body ilike '%' || m.q || '%'
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post(m.viewer_id, p.profile_id, p.visibility)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = m.viewer_id and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = m.viewer_id)
    )
  order by similarity(coalesce(p.body, ''), m.q) desc, p.created_at desc
  limit (select lim from match);
$$;

grant execute on function public.search_posts(text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 8. profile_activity — 0078's body, plus view_count
-- ---------------------------------------------------------------------------------

drop function if exists public.profile_activity(uuid, timestamptz, integer, text);

create function public.profile_activity(
  p_profile_id uuid,
  p_before     timestamptz default null,
  p_limit      integer default 24,
  p_type       text default null
)
returns table (
  activity_type        text,
  activity_at          timestamptz,
  activity_id          text,
  comment_body         text,
  post_id              uuid,
  post_body            text,
  post_kind            text,
  post_artifact        jsonb,
  post_visibility      text,
  post_created_at      timestamptz,
  like_count           integer,
  comment_count        integer,
  view_count           integer,
  is_own_post          boolean,
  author_id            uuid,
  author_username      text,
  author_display_name  text,
  author_avatar_url    text,
  author_country_code  text,
  author_accent_color  text,
  author_profile_theme jsonb,
  media                jsonb
)
language sql
stable
as $$
  with activity as (
    select
      'post'::text            as activity_type,
      p.created_at            as activity_at,
      'post:' || p.id::text   as activity_id,
      null::text              as comment_body,
      p.id                    as post_id
    from public.profile_posts p
    where p.profile_id = p_profile_id
      and (p_type is null or p_type = 'post')

    union all
    select
      'comment'::text,
      c.created_at,
      'comment:' || c.id::text,
      c.body,
      c.post_id
    from public.profile_post_comments c
    where c.profile_id = p_profile_id
      and (p_type is null or p_type = 'comment')

    union all
    select
      'like'::text,
      l.created_at,
      'like:' || l.post_id::text,
      null::text,
      l.post_id
    from public.profile_post_likes l
    where l.profile_id = p_profile_id
      and (p_type is null or p_type = 'like')
  )
  select
    a.activity_type,
    a.activity_at,
    a.activity_id,
    a.comment_body,
    p.id,
    p.body,
    p.kind,
    p.artifact,
    p.visibility,
    p.created_at,
    p.like_count,
    p.comment_count,
    p.view_count,
    (p.profile_id = p_profile_id) as is_own_post,
    pr.id,
    pr.username,
    pr.display_name,
    pr.avatar_url,
    case when pr.show_country_on_posts then pr.country_code else null end,
    case when pr.show_accent_on_posts then pr.accent_color else null end,
    pr.profile_theme,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  from activity a
  join public.profile_posts p on p.id = a.post_id
  join public.profiles pr on pr.id = p.profile_id
  where public.can_view_post((select auth.uid()), p.profile_id, p.visibility)
    and (p_before is null or a.activity_at < p_before)
  order by a.activity_at desc
  limit least(coalesce(p_limit, 24), 60);
$$;

grant execute on function public.profile_activity(uuid, timestamptz, integer, text) to anon, authenticated;
