-- Contacts feed scope: community_feed learns p_mode = 'contacts', restricting
-- the feed to mutual follows (public.profile_contacts, the trigger-maintained
-- mutual-follow set from 0025). Anonymous callers passing 'contacts' get an
-- empty feed (auth.uid() is null, no contact rows match).
--
-- Same signature and return shape as 0044 (0065 kept the read-time sanitize
-- call as harmless idempotent defense), so this is a create-or-replace: no
-- drop, no grant changes, no client type changes.

create or replace function public.community_feed(
  p_mode       text default 'discover',
  p_before     timestamptz default null,
  p_limit      integer default 20,
  p_kind       text default null,
  p_media_type text default null,
  p_tag        text default null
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
      p_mode is distinct from 'contacts'
      or exists (
        select 1 from public.profile_contacts c
        where (select auth.uid()) in (c.profile_a, c.profile_b)
          and p.profile_id in (c.profile_a, c.profile_b)
          and p.profile_id <> (select auth.uid())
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

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text) to anon, authenticated;
