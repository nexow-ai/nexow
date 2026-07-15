-- Profile theme snapshots: the public profile theme becomes a full appearance
-- snapshot (one theme = light + dark ThemeDef + structural settings) instead of
-- a closed preset enum. The snapshot is written canonicalized (canonicalLook)
-- and sanitized client-side on every read (sanitizePrefs) — the local-first
-- pattern — so the server only guards size. `profile_theme_preset` (0028) stays
-- as the back-compat fallback for old rows/clients and is still written when a
-- built-in preset is chosen.
--
-- Also rebuilds community_feed (last: 0034) and profile_activity (last: 0027)
-- to surface the author's theme so feed/profile post cards can render in the
-- author's look. Exposed unconditionally: a profile's theme is part of its
-- public identity (profiles are world-readable), unlike the accent/country
-- flags which have per-post visibility toggles.

alter table public.profiles
  add column if not exists profile_theme jsonb;

alter table public.profiles
  drop constraint if exists profile_theme_size;

-- A canonical AppearancePrefs snapshot is ~2–4 KB; 16 KB leaves headroom while
-- blocking abuse of a world-readable column.
alter table public.profiles
  add constraint profile_theme_size
    check (profile_theme is null or pg_column_size(profile_theme) < 16384);

-- ---------------------------------------------------------------------------
-- community_feed: 0034 body + author_profile_theme. The return signature
-- changes, so drop + recreate.
-- ---------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text);

create function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null
)
returns table (
  id                   uuid,
  profile_id           uuid,
  body                 text,
  kind                 text,
  artifact             jsonb,
  created_at           timestamptz,
  updated_at           timestamptz,
  like_count           integer,
  comment_count        integer,
  install_count        integer,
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
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    p.install_count,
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
  where (p_before is null or p.created_at < p_before)
    and (p_kind is null or p.kind = p_kind)
    and (
      p_media_type is null
      or exists (
        select 1 from public.profile_post_media m
        where m.post_id = p.id and m.media_type = p_media_type
      )
    )
    and (
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- profile_activity: 0027 body + author_profile_theme. Same drop + recreate.
-- ---------------------------------------------------------------------------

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
  post_created_at      timestamptz,
  like_count           integer,
  comment_count        integer,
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
    p.created_at,
    p.like_count,
    p.comment_count,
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
  where (p_before is null or a.activity_at < p_before)
  order by a.activity_at desc
  limit least(coalesce(p_limit, 24), 60);
$$;

grant execute on function public.profile_activity(uuid, timestamptz, integer, text) to anon, authenticated;
