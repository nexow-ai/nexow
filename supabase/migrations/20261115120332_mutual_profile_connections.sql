-- Bounded, viewer-relative social context; never an arbitrary user's private graph.
create or replace function private.mutual_profile_connections(p_profiles uuid[])
returns table(profile_id uuid, friends jsonb, friends_count bigint, followed_by jsonb, followed_by_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.session_meets_mfa() then return; end if;
  if coalesce(cardinality(p_profiles),0) > 24 then raise exception 'too_many_profiles'; end if;
  return query
  with targets as (
    select distinct p.id from public.profiles p where p.id = any(p_profiles)
      and p.id <> auth.uid()
      and not private.chat_room_blocked(auth.uid(), p.id)
  ), viewer_friends as (
    select f.profile_b as id from public.profile_friends f where f.profile_a=auth.uid()
    union select f.profile_a from public.profile_friends f where f.profile_b=auth.uid()
  ), edges as (
    select t.id as target, f.id as person, 'friends' as kind
    from targets t cross join viewer_friends f
    join public.profile_friends other on other.profile_a=least(t.id,f.id) and other.profile_b=greatest(t.id,f.id)
    union all
    select t.id, outgoing.following_id, 'followed'
    from targets t join public.profile_follows incoming on incoming.following_id=t.id
      join public.profile_follows outgoing on outgoing.follower_id=auth.uid() and outgoing.following_id=incoming.follower_id
  ), visible as (
    select e.*, p.username,p.display_name,p.avatar_url,
      row_number() over(partition by e.target,e.kind order by coalesce(p.display_name,p.username,''),p.id) as n
    from edges e join public.profiles p on p.id=e.person
    where p.id not in (auth.uid(),e.target)
      and not private.chat_room_blocked(auth.uid(),p.id)
      and not private.chat_room_blocked(e.target,p.id)
  ), groups as (
    select v.target,v.kind,count(*) as total,
      jsonb_agg(jsonb_build_object('id',v.person,'username',v.username,'display_name',v.display_name,'avatar_url',v.avatar_url) order by v.n)
        filter(where v.n <= 3) as preview
    from visible v group by v.target,v.kind
  )
  select t.id,coalesce(f.preview,'[]'::jsonb),coalesce(f.total,0),coalesce(b.preview,'[]'::jsonb),coalesce(b.total,0)
    from targets t left join groups f on f.target=t.id and f.kind='friends'
      left join groups b on b.target=t.id and b.kind='followed';
end; $$;
revoke all on function private.mutual_profile_connections(uuid[]) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.mutual_profile_connections(uuid[]) to authenticated;
create or replace function public.mutual_profile_connections(p_profiles uuid[])
returns table(profile_id uuid, friends jsonb, friends_count bigint, followed_by jsonb, followed_by_count bigint)
language sql stable security invoker set search_path = '' as $$
 select * from private.mutual_profile_connections(p_profiles);
$$;
revoke all on function public.mutual_profile_connections(uuid[]) from public,anon;
grant execute on function public.mutual_profile_connections(uuid[]) to authenticated;

-- Public follower counts are already readable; group them once for the card row.
create function public.profile_follow_counts(p_profiles uuid[])
returns table(profile_id uuid, followers_count bigint)
language plpgsql stable security invoker set search_path='' as $$
begin
 if coalesce(cardinality(p_profiles),0)>24 then raise exception 'too_many_profiles'; end if;
 return query select p.id,count(f.follower_id) from public.profiles p
 left join public.profile_follows f on f.following_id=p.id
 where p.id=any(p_profiles) group by p.id;
end $$;
revoke all on function public.profile_follow_counts(uuid[]) from public;
grant execute on function public.profile_follow_counts(uuid[]) to anon,authenticated;
