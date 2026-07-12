-- Fast profile discovery: trigram indexes for ILIKE + a single ranked RPC that
-- resolves contacts / followers / following in one database round trip (replaces
-- four separate PostgREST queries from the client).
--
-- Apply via `supabase db push` or paste in the Supabase SQL editor.

create extension if not exists pg_trgm with schema extensions;

-- Accelerate username / display_name pattern search (ILIKE '%query%').
create index if not exists profiles_username_trgm_idx
  on public.profiles using gin (username extensions.gin_trgm_ops);

create index if not exists profiles_display_name_trgm_idx
  on public.profiles using gin (display_name extensions.gin_trgm_ops)
  where display_name is not null;

-- Speed up viewer→following lookups (follower_id was missing an index).
create index if not exists profile_follows_follower_idx
  on public.profile_follows (follower_id);

-- ---------------------------------------------------------------------------
-- search_profiles: public profile search ranked contacts → followers →
-- following → everyone else, then by match quality.
-- security invoker so auth.uid() resolves to the caller (anon → null).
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
  -- Pull a wider candidate pool (trigram-backed), then re-rank so contacts in
  -- the graph are never pushed out by unrelated public hits.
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
