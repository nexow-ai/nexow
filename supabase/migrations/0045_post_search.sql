-- Full-text post search: trigram-backed ILIKE over post bodies (same approach
-- as search_profiles — better than tsvector for short/partial queries and the
-- pg_trgm extension is already installed by 0038). Returns community_feed-shaped
-- rows (sanitized artifact, per-viewer flags, block exclusion) ranked by match
-- similarity then recency.

create index if not exists profile_posts_body_trgm_idx
  on public.profile_posts using gin (body extensions.gin_trgm_ops)
  where body is not null;

create or replace function public.search_posts(
  p_query text,
  p_limit integer default 20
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
  where not exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = m.viewer_id and b.blocked_id = p.profile_id)
       or (b.blocker_id = p.profile_id and b.blocked_id = m.viewer_id)
  )
  order by similarity(coalesce(p.body, ''), m.q) desc, p.created_at desc
  limit (select lim from match);
$$;

grant execute on function public.search_posts(text, integer) to anon, authenticated;
