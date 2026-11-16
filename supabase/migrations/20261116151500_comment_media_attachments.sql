-- Ordered image/video attachments on the existing comment. Widget artifacts,
-- comment/reply RLS, edit windows, mention/notification and rate triggers stay.
alter table public.profile_post_comments add column if not exists media jsonb not null default '[]'::jsonb;
alter table public.profile_post_comments drop constraint if exists profile_post_comments_media_shape;
alter table public.profile_post_comments add constraint profile_post_comments_media_shape
  check (jsonb_typeof(media) = 'array' and jsonb_array_length(media) <= 8 and octet_length(media::text) <= 32768);
alter table public.profile_post_comments drop constraint if exists profile_post_comments_body_len;
alter table public.profile_post_comments add constraint profile_post_comments_body_len check (
  char_length(body) <= 1000 and (char_length(body) >= 1 or artifact is not null or jsonb_array_length(media) > 0)
);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('comment-media','comment-media',false,31457280,array['image/png','image/jpeg','image/gif','image/webp','video/mp4','video/webm','video/quicktime'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

-- Parse a known path segment once; comparisons retain the comment/post PK index.
create or replace function private.comment_media_uuid(value text) returns uuid
language sql immutable set search_path = '' as $$
  select case when value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then value::uuid else null end;
$$;

create or replace function private.comment_media_attached(path text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  return exists(select 1 from public.profile_post_comments c
    where c.id=private.comment_media_uuid(split_part(path,'/',4))
      and c.media @> jsonb_build_array(jsonb_build_object('storage_path',path)));
end;
$$;

create or replace function private.comment_media_visible(path text,viewer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profile_post_comments c join public.profile_posts p on p.id=c.post_id
    where c.id=private.comment_media_uuid(split_part(path,'/',4))
      and c.media @> jsonb_build_array(jsonb_build_object('storage_path',path))
      and public.can_view_post(viewer,p.profile_id,p.visibility));
$$;

revoke all on function private.comment_media_uuid(text),private.comment_media_attached(text),private.comment_media_visible(text,uuid) from public;
grant execute on function private.comment_media_uuid(text),private.comment_media_visible(text,uuid) to anon,authenticated;
grant execute on function private.comment_media_attached(text) to authenticated;

drop policy if exists "Comment media follows its comment visibility" on storage.objects;
create policy "Comment media follows its comment visibility" on storage.objects for select to anon,authenticated using (
  bucket_id='comment-media' and (
    split_part(name,'/',1)=(select auth.uid())::text
    or private.comment_media_visible(name,(select auth.uid()))
  )
);
drop policy if exists "Authors upload comment media drafts" on storage.objects;
create policy "Authors upload comment media drafts" on storage.objects for insert to authenticated with check (
  bucket_id='comment-media' and split_part(name,'/',1)=(select auth.uid())::text
  and split_part(name,'/',2)='comments'
  and private.comment_media_uuid(split_part(name,'/',4)) is not null
  and array_length(string_to_array(name,'/'),1)=5
  and exists(select 1 from public.profile_posts p where p.id=private.comment_media_uuid(split_part(name,'/',3))
    and public.can_view_post((select auth.uid()),p.profile_id,p.visibility))
);
drop policy if exists "Authors remove unattached comment media" on storage.objects;
create policy "Authors remove unattached comment media" on storage.objects for delete to authenticated using (
  bucket_id='comment-media' and split_part(name,'/',1)=(select auth.uid())::text
  and not private.comment_media_attached(name)
);
-- No UPDATE policy: uploads never overwrite a posted or pending attachment.

-- DELETE obtains the object row lock before this trigger runs. Recheck with a
-- fresh SPI snapshot: an attachment transaction may have committed while the
-- delete waited behind its KEY SHARE lock. Preserve trusted account cleanup.
create or replace function private.guard_comment_media_object_delete() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if old.bucket_id<>'comment-media' or current_user='service_role' then return old; end if;
  if private.comment_media_attached(old.name) then
    raise exception 'posted comment media cannot be deleted' using errcode='42501';
  end if;
  return old;
end;
$$;
revoke all on function private.guard_comment_media_object_delete() from public,anon,authenticated;
drop trigger if exists guard_comment_media_object_delete on storage.objects;
create trigger guard_comment_media_object_delete before delete on storage.objects
for each row execute function private.guard_comment_media_object_delete();

create or replace function private.guard_comment_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare item jsonb; object_meta jsonb; expected_prefix text; seen text[]:='{}'; kind text; mime text; bytes bigint;
begin
  if tg_op='UPDATE' and old.media is distinct from new.media then
    raise exception 'comment attachments are immutable' using errcode='42501';
  end if;
  if jsonb_typeof(new.media) is distinct from 'array' or jsonb_array_length(new.media)>8 then
    raise exception 'a comment supports at most eight media attachments' using errcode='23514';
  end if;
  -- BEFORE triggers precede the table's WITH CHECK. Reject forged media owners
  -- before privileged metadata reads/locks. Only the actual trusted DB role is
  -- exempt; user-controlled JWT metadata never grants this bypass.
  if jsonb_array_length(new.media)>0 and (select auth.uid()) is distinct from new.profile_id
    and current_setting('role',true) is distinct from 'service_role' then
    raise exception 'comment media must belong to the current author' using errcode='42501';
  end if;
  -- Existing whitespace-only legacy rows remain readable; every new body write
  -- must carry meaningful text, a widget or media, without rewriting old content.
  if char_length(btrim(new.body))=0 and new.artifact is null and jsonb_array_length(new.media)=0 then
    raise exception 'a comment needs text or an attachment' using errcode='23514';
  end if;
  if new.parent_id is not null and not exists(select 1 from public.profile_post_comments c where c.id=new.parent_id and c.post_id=new.post_id) then
    raise exception 'reply parent belongs to another post or is unavailable' using errcode='23514';
  end if;
  expected_prefix:=new.profile_id::text||'/comments/'||new.post_id::text||'/'||new.id::text||'/';
  for item in select value from jsonb_array_elements(new.media) loop
    kind:=item->>'media_type'; mime:=item->>'mime_type';
    if jsonb_typeof(item) is distinct from 'object' or private.comment_media_uuid(item->>'id') is null
      or item->>'id'=any(seen) or kind is null or kind not in ('image','video') or mime is null
      or left(coalesce(item->>'storage_path',''),length(expected_prefix))<>expected_prefix
      or split_part(item->>'storage_path','/',5) not like (item->>'id')||'.%'
      or array_length(string_to_array(item->>'storage_path','/'),1)<>5
      or item ? 'url' then
      raise exception 'invalid comment media descriptor or owner path' using errcode='23514';
    end if;
    seen:=array_append(seen,item->>'id');
    if (kind='image' and mime not in ('image/png','image/jpeg','image/gif','image/webp'))
      or (kind='video' and mime not in ('video/mp4','video/webm','video/quicktime')) then
      raise exception 'unsupported comment media type' using errcode='23514';
    end if;
    if jsonb_typeof(item->'size_bytes') is distinct from 'number' or (item->>'size_bytes') !~ '^[0-9]+$' then
      raise exception 'invalid comment media size' using errcode='23514';
    end if;
    bytes:=(item->>'size_bytes')::bigint;
    if bytes<1 or bytes>(case when kind='image' then 8388608 else 31457280 end) then
      raise exception 'comment media exceeds its size limit' using errcode='23514';
    end if;
    if (item ? 'width' and (jsonb_typeof(item->'width') is distinct from 'number' or (item->>'width') !~ '^[1-9][0-9]{0,4}$'))
      or (item ? 'height' and (jsonb_typeof(item->'height') is distinct from 'number' or (item->>'height') !~ '^[1-9][0-9]{0,4}$'))
      or (kind='video' and (jsonb_typeof(item->'duration') is distinct from 'number' or (item->>'duration')::numeric<=0 or (item->>'duration')::numeric>60)) then
      raise exception 'invalid comment media dimensions or duration' using errcode='23514';
    end if;
    select o.metadata into object_meta from storage.objects o where o.bucket_id='comment-media' and o.name=item->>'storage_path' for key share;
    if not found or coalesce(object_meta->>'mimetype','')<>mime or coalesce(object_meta->>'size','')<>bytes::text then
      raise exception 'comment media upload is missing or metadata does not match' using errcode='23514';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.guard_comment_media() from public,anon,authenticated;
drop trigger if exists guard_comment_media on public.profile_post_comments;
create trigger guard_comment_media before insert or update of media,body,artifact,post_id,parent_id,profile_id,id on public.profile_post_comments
for each row execute function private.guard_comment_media();

-- Include private comment uploads in the existing bounded account-deletion sweep.
create or replace function public.account_storage_objects(p_user uuid,p_limit integer default 500)
returns table(bucket_id text,name text) language sql stable security definer set search_path='' as $$
  select o.bucket_id,o.name from storage.objects o where
    (o.bucket_id in ('avatars','banners','sync','profile-posts','camera-roll','widget-files','comment-media') and split_part(o.name,'/',1)=p_user::text)
    or (o.bucket_id='dm-media' and split_part(o.name,'/',1)='dm' and p_user::text=any(string_to_array(split_part(o.name,'/',2),'_')))
    or (o.bucket_id='dm-media' and split_part(o.name,'/',1)='g' and split_part(o.name,'/',3)=p_user::text)
    or (o.bucket_id='dm-media' and split_part(o.name,'/',1)='g' and split_part(o.name,'/',2) in (select g.id::text from public.dm_groups g where g.creator_id=p_user))
    or o.owner_id=p_user::text
  order by o.bucket_id,o.name limit greatest(1,least(coalesce(p_limit,500),1000));
$$;
revoke all on function public.account_storage_objects(uuid,integer) from public,anon,authenticated;
grant execute on function public.account_storage_objects(uuid,integer) to service_role;
