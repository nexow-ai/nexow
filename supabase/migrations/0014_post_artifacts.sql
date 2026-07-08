-- Marketplace seam: a post can carry a shareable Nexow artifact (v1: a library
-- widget snapshot) that other users add to their own library in one click.
--
-- Text/media posts keep working unchanged (kind defaults to 'text', artifact null).
-- The artifact is stored inline as jsonb; a size cap keeps a single post from
-- carrying an unbounded widget history. Extends 0013_social's community_feed to
-- surface both columns.

alter table public.profile_posts
  add column if not exists kind     text not null default 'text',
  add column if not exists artifact jsonb;

alter table public.profile_posts drop constraint if exists profile_posts_kind_check;
alter table public.profile_posts
  add constraint profile_posts_kind_check check (kind in ('text', 'widget'));

alter table public.profile_posts drop constraint if exists profile_posts_artifact_len;
alter table public.profile_posts
  add constraint profile_posts_artifact_len
  check (artifact is null or char_length(artifact::text) <= 200000);

-- Rebuild community_feed with the two new columns. The RETURNS TABLE shape
-- changes, so drop-then-recreate (create-or-replace can't alter the signature).
drop function if exists public.community_feed(text, timestamptz, integer);

create function public.community_feed(
  p_mode   text default 'discover',
  p_before timestamptz default null,
  p_limit  integer default 20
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

grant execute on function public.community_feed(text, timestamptz, integer) to anon, authenticated;
