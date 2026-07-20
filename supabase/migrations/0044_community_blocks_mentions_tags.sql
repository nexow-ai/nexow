-- Community wave 2:
--  1. Blocks actually hide content: community_feed and search_profiles exclude
--     profiles with a block in either direction relative to the viewer (0025
--     severed follows but Discover still showed both sides to each other).
--  2. Hashtag filter: community_feed gains p_tag (word-boundary match on the
--     post body, input sanitized + regex-escaped server-side).
--  3. @mention notifications: posts and comments notify mentioned users
--     (trigger-written, like/comment/follow rules apply — no self, no blocked).

-- ---------------------------------------------------------------------------
-- Hashtag pattern helper. Strips everything outside the client tokenizer's
-- charset ([alnum]_.-), escapes the regex-significant survivors ('.', '-'),
-- and wraps in word boundaries. Returns null for an empty/garbage tag so
-- callers can no-op instead of matching every '#'.
-- ---------------------------------------------------------------------------
create or replace function public.hashtag_pattern(p_tag text)
returns text
language sql
immutable
as $$
  select case
    when nullif(regexp_replace(coalesce(p_tag, ''), '[^[:alnum:]_.\-]+', '', 'g'), '') is null then null
    else '(^|[^[:alnum:]_])#'
      || regexp_replace(
           regexp_replace(coalesce(p_tag, ''), '[^[:alnum:]_.\-]+', '', 'g'),
           '([.\-])', '\\\1', 'g'
         )
      || '([^[:alnum:]_.\-]|$)'
  end;
$$;

grant execute on function public.hashtag_pattern(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- community_feed: 0040 body + block exclusion + p_tag. Signature changes, so
-- drop + recreate.
-- ---------------------------------------------------------------------------

drop function if exists public.community_feed(text, timestamptz, integer, text, text);

create function public.community_feed(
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
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = p.profile_id)
         or (b.blocker_id = p.profile_id and b.blocked_id = (select auth.uid()))
    )
  order by p.created_at desc
  limit least(coalesce(p_limit, 20), 50);
$$;

grant execute on function public.community_feed(text, timestamptz, integer, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- search_profiles: 0038 body + block exclusion in the candidate pool.
-- ---------------------------------------------------------------------------
create or replace function public.search_profiles(
  p_query text,
  p_limit integer default 20
)
returns table (
  id          uuid,
  username    text,
  display_name text,
  avatar_url  text,
  following   boolean,
  relation    text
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
  ),
  candidates as (
    select
      pr.id,
      pr.username,
      pr.display_name,
      pr.avatar_url,
      m.q,
      m.viewer_id,
      m.lim,
      greatest(
        similarity(coalesce(pr.username, ''), m.q),
        similarity(coalesce(pr.display_name, ''), m.q)
      ) as sim
    from public.profiles pr
    cross join match m
    where pr.username is not null
      and pr.id is distinct from m.viewer_id
      and (
        pr.username ilike '%' || m.q || '%'
        or pr.display_name ilike '%' || m.q || '%'
      )
      and not exists (
        select 1 from public.profile_blocks b
        where (b.blocker_id = m.viewer_id and b.blocked_id = pr.id)
           or (b.blocker_id = pr.id and b.blocked_id = m.viewer_id)
      )
    order by sim desc
    limit 80
  ),
  ranked as (
    select
      c.id,
      c.username,
      c.display_name,
      c.avatar_url,
      c.q,
      c.viewer_id,
      c.lim,
      c.sim,
      exists (
        select 1
        from public.profile_follows f
        where f.follower_id = c.viewer_id
          and f.following_id = c.id
      ) as is_following,
      case
        when c.viewer_id is null then null::text
        when exists (
          select 1
          from public.profile_contacts ct
          where c.viewer_id in (ct.profile_a, ct.profile_b)
            and c.id in (ct.profile_a, ct.profile_b)
            and c.id <> c.viewer_id
        ) then 'contact'
        when exists (
          select 1
          from public.profile_follows f
          where f.following_id = c.viewer_id
            and f.follower_id = c.id
        ) then 'follower'
        when exists (
          select 1
          from public.profile_follows f
          where f.follower_id = c.viewer_id
            and f.following_id = c.id
        ) then 'following'
        else null::text
      end as rel,
      case
        when lower(c.username) = lower(c.q)
          or lower(coalesce(c.display_name, '')) = lower(c.q) then 0
        when lower(c.username) like lower(c.q) || '%'
          or lower(coalesce(c.display_name, '')) like lower(c.q) || '%' then 1
        else 2
      end as match_score
    from candidates c
  )
  select
    r.id,
    r.username,
    r.display_name,
    r.avatar_url,
    coalesce(r.is_following, false) as following,
    r.rel as relation
  from ranked r
  order by
    case r.rel
      when 'contact' then 0
      when 'follower' then 1
      when 'following' then 2
      else 3
    end,
    r.match_score,
    r.sim desc,
    coalesce(r.display_name, r.username)
  limit (select lim from match);
$$;

grant execute on function public.search_profiles(text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Mention notifications. New 'mention' type; recipients resolved from
-- @username tokens in the body (first 10, case-insensitive). Skips the actor,
-- anyone in a block relation with the actor, and — for comments — the post
-- owner, who already gets the 'comment' notification for the same row.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in ('like', 'comment', 'follow', 'mention'));

create or replace function private.notify_mentions(
  p_actor   uuid,
  p_post    uuid,
  p_comment uuid,
  p_body    text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  post_owner uuid;
begin
  if p_body is null or position('@' in p_body) = 0 then
    return;
  end if;
  select profile_id into post_owner from public.profile_posts where id = p_post;

  insert into public.profile_notifications (recipient_id, actor_id, type, post_id, comment_id)
  select distinct pr.id, p_actor, 'mention', p_post, p_comment
  from (
    select distinct lower(m.match[1]) as uname
    from regexp_matches(p_body, '@([[:alnum:]_][[:alnum:]_.\-]*)', 'g') as m(match)
    limit 10
  ) u
  join public.profiles pr on lower(pr.username) = u.uname
  where pr.id <> p_actor
    and not (p_comment is not null and pr.id = post_owner)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = pr.id and b.blocked_id = p_actor)
         or (b.blocker_id = p_actor and b.blocked_id = pr.id)
    );
end;
$$;

create or replace function private.notify_mentions_on_post()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.notify_mentions(new.profile_id, new.id, null, new.body);
  return null;
end;
$$;

drop trigger if exists profile_posts_notify_mentions on public.profile_posts;
create trigger profile_posts_notify_mentions
  after insert on public.profile_posts
  for each row execute procedure private.notify_mentions_on_post();

create or replace function private.notify_mentions_on_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.notify_mentions(new.profile_id, new.post_id, new.id, new.body);
  return null;
end;
$$;

drop trigger if exists profile_post_comments_notify_mentions on public.profile_post_comments;
create trigger profile_post_comments_notify_mentions
  after insert on public.profile_post_comments
  for each row execute procedure private.notify_mentions_on_comment();
