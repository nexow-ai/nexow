-- Profile collections page POSTS on the server before collecting their media.
-- A carousel contributes every matching attachment, without scanning history
-- in the client. This invoker function retains the existing post/media RLS.
create index if not exists profile_posts_profile_cursor_idx
  on public.profile_posts(profile_id, created_at desc, id desc);

-- profile_blocks exposes only the viewer's own blocks. Read the reverse edge
-- in a narrow helper without exposing either the roster or an arbitrary pair.
create function private.profile_content_unblocked(p_owner uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.profile_blocks b
   where (b.blocker_id=(select auth.uid()) and b.blocked_id=p_owner)
      or (b.blocker_id=p_owner and b.blocked_id=(select auth.uid())));
$$;
revoke all on function private.profile_content_unblocked(uuid) from public;
grant execute on function private.profile_content_unblocked(uuid) to anon,authenticated;

create function public.profile_content_page(
  p_profile uuid,
  p_kind text,
  p_limit integer default 24,
  p_before timestamptz default null,
  p_before_id uuid default null,
  p_ids uuid[] default null
) returns jsonb language sql stable security invoker set search_path=''
-- Bind names at creation: anon can execute this projection without acquiring
-- USAGE on the entire private schema merely to resolve the helper's name.
begin atomic
 with candidates as materialized (
  select p.id,p.profile_id,p.body,p.kind,p.visibility,p.created_at,p.updated_at,
    case when p.kind='widget' then jsonb_strip_nulls(jsonb_build_object(
      'title',p.artifact->'title','thumbnail',p.artifact->'thumbnail',
      'assetId',p.artifact->'assetId','locked',p.artifact->'locked')) else null end as artifact
  from public.profile_posts p
  where p.profile_id=p_profile
    and p_kind in ('photos','videos','widgets')
    and (p_ids is null or (cardinality(p_ids)<=48 and p.id=any(p_ids)))
    and (p_before is null or (p_before_id is not null and (p.created_at,p.id)<(p_before,p_before_id)))
    and ((p_kind='widgets' and p.kind='widget') or (p_kind in ('photos','videos') and exists(
      select 1 from public.profile_post_media m where m.post_id=p.id
        and m.media_type=case when p_kind='photos' then 'image' else 'video' end)))
    and private.profile_content_unblocked(p.profile_id)
  order by p.created_at desc,p.id desc
  limit greatest(1,least(coalesce(p_limit,24),48))+1
 ), page as materialized (
  select * from candidates order by created_at desc,id desc limit greatest(1,least(coalesce(p_limit,24),48))
 ), entries as (
  select p.*,coalesce((select jsonb_agg(jsonb_build_object(
    'id',m.id,'post_id',m.post_id,'profile_id',m.profile_id,'url',m.url,
    'media_type',m.media_type,'position',m.position,'created_at',m.created_at) order by m.position,m.id)
    from public.profile_post_media m where m.post_id=p.id),'[]'::jsonb) as media from page p
 )
 select jsonb_build_object(
  'posts',coalesce((select jsonb_agg(to_jsonb(e) order by created_at desc,id desc) from entries e),'[]'::jsonb),
  'next',case when (select count(*) from candidates)>greatest(1,least(coalesce(p_limit,24),48)) then
    (select jsonb_build_object('createdAt',created_at,'id',id) from page order by created_at,id limit 1) else null end);
end;
revoke all on function public.profile_content_page(uuid,text,integer,timestamptz,uuid,uuid[]) from public;
grant execute on function public.profile_content_page(uuid,text,integer,timestamptz,uuid,uuid[]) to anon,authenticated;
