-- Friends feed: my own posts are part of it.
--
-- `community_feed(p_mode => 'friends')` listed only posts by the viewer's friends
-- (profile_friends), so a post I had just published vanished from the very feed I read
-- my friends in — the scope where it matters most that they see it, and I see it next
-- to theirs. The viewer's own posts now pass the friends scope too, ordered by
-- created_at like everything else (same cursor, same page size, nothing re-sorted on
-- the client). Web (useCommunityFeed) and mobile (community_repository) both read this
-- RPC, so both pick it up without a client change.
--
-- A friend-tag filter (p_friend_tag) still narrows to the friends filed under that tag:
-- the viewer never tags themselves, so their own posts drop out of a tagged view, which
-- is what a tag means.
--
-- Same 8-argument signature and body as 0202 otherwise (create or replace: no overload,
-- no PGRST203). Not deploy-order sensitive: an app that predates it simply keeps seeing
-- the old rows.

create or replace function public.community_feed(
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
      -- The viewer's own posts sit in their friends feed, sorted with the rest.
      or p.profile_id = (select auth.uid())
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
