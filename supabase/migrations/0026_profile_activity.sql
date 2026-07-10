-- Public profile "Community" mosaic: a single, merged activity timeline for one
-- profile — the posts they published, the comments they wrote, and the posts they
-- liked — each carrying a snapshot of the target post (author, counts, media) so a
-- tile can render standalone.
--
-- Builds on 0012_profile_feed + 0013_social. Every source table is public-select,
-- so this reads for anon (the public /<username> page is server-rendered and
-- browsable signed-out). security invoker (default) + stable, mirroring
-- community_feed. Apply in the Supabase SQL editor or via `supabase db push`.

create or replace function public.profile_activity(
  p_profile_id uuid,
  p_before     timestamptz default null,
  p_limit      integer default 24,
  p_type       text default null
)
returns table (
  activity_type       text,
  activity_at         timestamptz,
  activity_id         text,
  comment_body        text,
  post_id             uuid,
  post_body           text,
  post_kind           text,
  post_created_at     timestamptz,
  like_count          integer,
  comment_count       integer,
  is_own_post         boolean,
  author_id           uuid,
  author_username     text,
  author_display_name text,
  author_avatar_url   text,
  author_country_code text,
  author_accent_color text,
  media               jsonb
)
language sql
stable
as $$
  with activity as (
    -- Posts the profile published.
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
    -- Comments the profile wrote (on any post).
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
    -- Posts the profile liked.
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
    pr.country_code,
    pr.accent_color,
    coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.position)
        from public.profile_post_media m
        where m.post_id = p.id
      ),
      '[]'::jsonb
    ) as media
  -- Join to the target post so activity on a since-deleted post drops out cleanly.
  from activity a
  join public.profile_posts p on p.id = a.post_id
  join public.profiles pr on pr.id = p.profile_id
  where (p_before is null or a.activity_at < p_before)
  order by a.activity_at desc
  limit least(coalesce(p_limit, 24), 60);
$$;

grant execute on function public.profile_activity(uuid, timestamptz, integer, text) to anon, authenticated;
