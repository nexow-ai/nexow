-- Suggested public profiles for the Community search popover's empty state.
-- Surfaces active public accounts the viewer is not already following (or, when
-- signed out, recent public posters) so opening search is useful before typing.
--
-- Same return shape as search_profiles so the people row UI can render either.
-- Apply via `supabase db push` or paste in the Supabase SQL editor.

create or replace function public.suggested_profiles(
  p_limit integer default 10
)
returns table (
  id           uuid,
  username     text,
  display_name text,
  avatar_url   text,
  following    boolean,
  relation     text
)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select
      auth.uid() as viewer_id,
      least(greatest(coalesce(p_limit, 10), 1), 30) as lim
  ),
  recent as (
    select
      p.profile_id,
      max(p.created_at) as last_post_at
    from public.profile_posts p
    where p.visibility = 'public'
      and p.feed_listed
    group by p.profile_id
  ),
  candidates as (
    select
      pr.id,
      pr.username,
      pr.display_name,
      pr.avatar_url,
      p.viewer_id,
      p.lim,
      r.last_post_at,
      exists (
        select 1
        from public.profile_follows f
        where f.follower_id = p.viewer_id
          and f.following_id = pr.id
      ) as is_following,
      case
        when p.viewer_id is null then null::text
        when exists (
          select 1
          from public.profile_friends fr
          where p.viewer_id in (fr.profile_a, fr.profile_b)
            and pr.id in (fr.profile_a, fr.profile_b)
            and pr.id <> p.viewer_id
        ) then 'friend'
        when exists (
          select 1
          from public.profile_follows f
          where f.following_id = p.viewer_id
            and f.follower_id = pr.id
        ) then 'follower'
        else null::text
      end as rel
    from public.profiles pr
    cross join params p
    left join recent r on r.profile_id = pr.id
    where pr.username is not null
      and pr.id is distinct from p.viewer_id
      -- Recommendations are people to follow; skip anyone already followed / friends.
      and (
        p.viewer_id is null
        or (
          not exists (
            select 1
            from public.profile_follows f
            where f.follower_id = p.viewer_id
              and f.following_id = pr.id
          )
          and not exists (
            select 1
            from public.profile_friends fr
            where p.viewer_id in (fr.profile_a, fr.profile_b)
              and pr.id in (fr.profile_a, fr.profile_b)
              and pr.id <> p.viewer_id
          )
        )
      )
      and (
        p.viewer_id is null
        or not exists (
          select 1
          from public.profile_blocks b
          where (b.blocker_id = p.viewer_id and b.blocked_id = pr.id)
             or (b.blocker_id = pr.id and b.blocked_id = p.viewer_id)
        )
      )
  )
  select
    c.id,
    c.username,
    c.display_name,
    c.avatar_url,
    coalesce(c.is_following, false) as following,
    c.rel as relation
  from candidates c
  order by
    c.last_post_at desc nulls last,
    coalesce(c.display_name, c.username)
  limit (select lim from params);
$$;

grant execute on function public.suggested_profiles(integer) to anon, authenticated;

comment on function public.suggested_profiles(integer) is
  'Public profiles worth following for the Community search empty state, ranked by recent public feed activity.';
