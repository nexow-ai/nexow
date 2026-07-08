-- Marketplace tab: the Community feed can now be filtered to a post kind, so the
-- Marketplace shows only widget/artifact posts. Adds an optional p_kind arg to
-- community_feed (null = all kinds, unchanged behaviour for Discover/Following).

drop function if exists public.community_feed(text, timestamptz, integer);

create function public.community_feed(
  p_mode   text default 'discover',
  p_before timestamptz default null,
  p_limit  integer default 20,
  p_kind   text default null
)
returns table (
  id                  uuid,
  profile_id          uuid,
  body                text,
  kind                text,
  artifact            jsonb,
  created_at          timestamptz,
  updated_at          timestamptz,
  like_count          integer,
  comment_count       integer,
  author_username     text,
  author_display_name text,
  author_avatar_url   text,
  liked_by_viewer     boolean,
  following_author    boolean,
  media               jsonb
)
language sql
stable
as $$
  select
    p.id,
    p.profile_id,
    p.body,
    p.kind,
    p.artifact,
    p.created_at,
    p.updated_at,
    p.like_count,
    p.comment_count,
    pr.username,
    pr.display_name,
    pr.avatar_url,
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
      p_mode is distinct from 'following'
      or exists (
        select 1 from public.profile_follows f2
        where f2.follower_id = (select auth.uid()) and f2.following_id = p.profile_id
      )
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text) to anon, authenticated;
