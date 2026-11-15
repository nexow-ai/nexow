-- Private, instance-scoped DATA collaboration. Public lineage rooms, shared
-- screens and deployed backend memberships retain their separate permissions.
create table public.widget_data_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  widget_id text not null check(char_length(widget_id) between 1 and 200),
  title text not null check(char_length(title) between 1 and 120),
  source jsonb not null check(jsonb_typeof(source) = 'object' and pg_column_size(source) <= 524288),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index widget_data_sessions_source_idx on public.widget_data_sessions(owner_id, widget_id) where active;
-- Never expose personal before-images/tombstones through the guest-readable
-- session row. Only the controlled definer functions below access this table.
create table private.widget_data_personal_baselines (
  session_id uuid primary key references public.widget_data_sessions(id) on delete cascade,
  docs jsonb not null check(pg_column_size(docs)<=3145728),
  source_version text,
  applied boolean
);
alter table private.widget_data_personal_baselines enable row level security;
revoke all on private.widget_data_personal_baselines from public,anon,authenticated;
create table public.widget_data_members (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.widget_data_sessions(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  status text not null check(status in ('pending','active','revoked','left')),
  updated_at timestamptz not null default now(),
  unique(session_id, profile_id)
);
create index widget_data_members_inbox_idx on public.widget_data_members(profile_id, status, session_id);
create table public.widget_data_items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.widget_data_sessions(id) on delete cascade,
  kind text not null check(kind in ('state','store')),
  key text not null check(char_length(key) between 1 and 200 and key not in ('__proto__','constructor','prototype')),
  value jsonb not null check(pg_column_size(value) <= 65536),
  rev bigint not null default 1 check(rev > 0),
  deleted boolean not null default false,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique(session_id, kind, key)
);

create function private.widget_data_actor() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid(); s text := auth.jwt()->>'session_id';
begin
  if u is null or not public.session_meets_mfa() then return null; end if;
  -- Real Supabase sessions carry session_id. Recheck it on every operation so
  -- logging out invalidates access even before the JWT's ordinary expiry.
  if s is null or s !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return null; end if;
  if not exists(select 1 from auth.sessions a where a.id=s::uuid and a.user_id=u) then return null; end if;
  return u;
end $$;
create function private.widget_data_unblocked(a uuid,b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select a = b or not exists(select 1 from public.profile_blocks p where (p.blocker_id=a and p.blocked_id=b) or (p.blocker_id=b and p.blocked_id=a));
$$;
create function private.widget_data_access(s uuid,u uuid) returns boolean language sql stable security definer set search_path = '' as $$
 select coalesce(u is not null and u=private.widget_data_actor() and exists(
   select 1 from public.widget_data_sessions d where d.id=s and d.active and private.widget_data_unblocked(d.owner_id,u)
   and (d.owner_id=u or exists(select 1 from public.widget_data_members m where m.session_id=s and m.profile_id=u and m.status='active'))
 ),false);
$$;
alter table public.widget_data_sessions enable row level security;
alter table public.widget_data_members enable row level security;
alter table public.widget_data_items enable row level security;
create policy "Active participants read private widget sources" on public.widget_data_sessions for select to authenticated using(private.widget_data_access(id,(select auth.uid())));
-- A removed member may see their OWN status tombstone, never the source/data.
create policy "Owner or subject reads widget invitations" on public.widget_data_members for select to authenticated using(
  private.widget_data_actor() is not null and (profile_id=(select auth.uid()) or exists(select 1 from public.widget_data_sessions d where d.id=session_id and d.owner_id=(select auth.uid())))
);
create policy "Active participants read private widget data" on public.widget_data_items for select to authenticated using(private.widget_data_access(session_id,(select auth.uid())));
revoke all on public.widget_data_sessions,public.widget_data_members,public.widget_data_items from anon,authenticated;
grant select on public.widget_data_sessions,public.widget_data_members,public.widget_data_items to authenticated;
grant all on public.widget_data_sessions,public.widget_data_members,public.widget_data_items to service_role;

-- Personal documents can also be written by mobile and unattached tabs. Keep
-- their server versions; widget_data_items revisions cover a different store.
create function private.widget_data_personal_image(u uuid,w text) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('collection',d.collection,'docId',d.doc_id,'data',d.data,'deleted',d.deleted,'origin',d.origin,'updatedAt',d.updated_at) order by d.collection,d.doc_id),'[]'::jsonb)
 from public.user_docs d where d.user_id=u and ((d.collection='state' and d.doc_id=w) or (d.collection='widget-data' and left(d.doc_id,char_length(w)+1)=w||':'));
$$;
revoke all on function private.widget_data_personal_image(uuid,text) from public,anon,authenticated;

create function private.widget_data_personal_cas(u uuid,c text,k text,v jsonb,removed boolean,expected jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare written public.user_docs;
begin
 if expected is null then
  insert into public.user_docs(user_id,collection,doc_id,data,deleted,origin) values(u,c,k,v,removed,'widget-data-end') on conflict do nothing returning * into written;
 else
  update public.user_docs d set data=v,deleted=removed,origin='widget-data-end'
  where d.user_id=u and d.collection=c and d.doc_id=k and d.updated_at=(expected->>'updatedAt')::timestamptz
   and d.deleted=(expected->>'deleted')::boolean
   and d.data is not distinct from case when (expected->>'deleted')::boolean then null else expected->'data' end
  returning * into written;
 end if;
 if written.user_id is null then raise exception 'personal_data_conflict' using errcode='40001'; end if;
 return jsonb_build_object('collection',written.collection,'docId',written.doc_id,'data',written.data,'deleted',written.deleted,'origin',written.origin,'updatedAt',written.updated_at);
end $$;
revoke all on function private.widget_data_personal_cas(uuid,text,text,jsonb,boolean,jsonb) from public,anon,authenticated;

-- Only the server can increase cost. Its tier/seat limits are passed after
-- requireCollabTier; serialize owner creation so concurrent requests obey them.
create function private.create_widget_data_session(p_owner uuid,p_widget text,p_title text,p_source jsonb,p_items jsonb,p_profiles uuid[],p_seat_limit integer,p_session_limit integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s uuid; peer uuid; item jsonb; count_existing integer; file jsonb; paths text[]:='{}'; file_path text; source_chars integer:=0; personal jsonb; seed jsonb; sent jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('widget-data:'||p_owner::text,0));
  if not exists(select 1 from public.user_docs d where d.user_id=p_owner and d.collection='widget' and d.doc_id=p_widget and not d.deleted) then raise exception 'widget_not_owned' using errcode='42501'; end if;
  if p_seat_limit not between 1 and 64 or p_session_limit not between 1 and 100 then raise exception 'invalid_limits'; end if;
  if jsonb_typeof(p_source) is distinct from 'object' or pg_column_size(p_source)>524288 or jsonb_typeof(p_source->'code') is distinct from 'string' or char_length(p_source->>'code') > 300000 or char_length(p_source->>'code')=0 then raise exception 'invalid_source'; end if;
  if exists(select 1 from jsonb_object_keys(p_source) k where k not in ('code','files')) then raise exception 'invalid_source'; end if;
  if p_source ? 'files' then
    if jsonb_typeof(p_source->'files') is distinct from 'array' or jsonb_array_length(p_source->'files') not between 1 and 48 then raise exception 'invalid_source'; end if;
    for file in select value from jsonb_array_elements(p_source->'files') loop
      if jsonb_typeof(file) is distinct from 'object' or jsonb_typeof(file->'path') is distinct from 'string' or jsonb_typeof(file->'code') is distinct from 'string' then raise exception 'invalid_source'; end if;
      if exists(select 1 from jsonb_object_keys(file) k where k not in ('path','code')) then raise exception 'invalid_source'; end if;
      file_path:=file->>'path'; source_chars:=source_chars+char_length(file->>'code');
      if char_length(file_path) not between 1 and 120 or file_path !~ '^[A-Za-z0-9._/-]+$' or file_path ~ '^/|/$|//' or file_path ~ '(^|/)\.' or file_path !~ '\.(js|json|css|md)$' or array_length(string_to_array(file_path,'/'),1)>5
        or file_path ~* '(^|/)(backend|server|private|secrets?|credentials)(\.|/|$)' or lower(file_path)='app.json' or file_path=any(paths) or source_chars>300000 then raise exception 'invalid_source'; end if;
      if file_path='index.js' and file->>'code' is distinct from p_source->>'code' then raise exception 'invalid_source'; end if;
      paths:=array_append(paths,file_path);
    end loop;
    if not ('index.js'=any(paths)) then raise exception 'invalid_source'; end if;
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>1000 or pg_column_size(p_items)>2097152 then raise exception 'invalid_items'; end if;
  select id into s from public.widget_data_sessions where owner_id=p_owner and widget_id=p_widget and active;
  if s is null then
    personal:=private.widget_data_personal_image(p_owner,p_widget);
    select coalesce(jsonb_agg(x.item order by x.item->>'kind',x.item->>'key'),'[]'::jsonb) into seed from (
      select jsonb_build_object('kind','state','key',e.key,'value',e.value) as item from jsonb_array_elements(personal) d
        cross join lateral jsonb_each(case when not (d->>'deleted')::boolean and d->>'collection'='state' and jsonb_typeof(d->'data'->'state')='object' then d->'data'->'state' else '{}'::jsonb end) e
      union all
      select jsonb_build_object('kind','store','key',d->'data'->>'key','value',d->'data'->'value') from jsonb_array_elements(personal) d where not (d->>'deleted')::boolean and d->>'collection'='widget-data'
    ) x;
    select coalesce(jsonb_agg(jsonb_build_object('kind',d->>'kind','key',d->>'key','value',d->'value') order by d->>'kind',d->>'key'),'[]'::jsonb) into sent from jsonb_array_elements(p_items) d;
    if seed is distinct from sent then raise exception 'personal_data_conflict' using errcode='40001'; end if;
    select (select count(*) from public.widget_data_sessions where owner_id=p_owner and active)+(select count(*) from public.screen_collab_sessions where owner_id=p_owner and status<>'ended') into count_existing;
    if count_existing>=p_session_limit then raise exception 'session_limit'; end if;
    insert into public.widget_data_sessions(owner_id,widget_id,title,source) values(p_owner,p_widget,p_title,p_source) returning id into s;
    insert into private.widget_data_personal_baselines(session_id,docs,source_version)
    values(s,personal,(select data->>'activeVersionId' from public.user_docs where user_id=p_owner and collection='widget' and doc_id=p_widget and not deleted));
    for item in select value from jsonb_array_elements(p_items) loop
      insert into public.widget_data_items(session_id,kind,key,value,updated_by) values(s,item->>'kind',item->>'key',coalesce(item->'value','null'::jsonb),p_owner);
    end loop;
  end if;
  foreach peer in array coalesce(p_profiles,'{}'::uuid[]) loop
    if peer=p_owner or not private.widget_data_unblocked(p_owner,peer) or not exists(select 1 from public.profile_friends f where f.profile_a=least(p_owner,peer) and f.profile_b=greatest(p_owner,peer)) then raise exception 'not_a_friend'; end if;
    if exists(select 1 from public.widget_data_members where session_id=s and profile_id=peer and status in ('pending','active')) then continue; end if;
    select count(*) into count_existing from public.widget_data_members where session_id=s and status in ('pending','active');
    if count_existing>=p_seat_limit then raise exception 'seat_limit'; end if;
    insert into public.widget_data_members(session_id,profile_id,status) values(s,peer,'pending') on conflict(session_id,profile_id) do update set status='pending',updated_at=now();
  end loop;
  return s;
end $$;
create function public.create_widget_data_session(p_owner uuid,p_widget text,p_title text,p_source jsonb,p_items jsonb,p_profiles uuid[],p_seat_limit integer,p_session_limit integer)
returns uuid language sql security invoker set search_path = '' as $$ select private.create_widget_data_session(p_owner,p_widget,p_title,p_source,p_items,p_profiles,p_seat_limit,p_session_limit); $$;
revoke all on function private.create_widget_data_session(uuid,text,text,jsonb,jsonb,uuid[],integer,integer) from public,anon,authenticated;
revoke all on function public.create_widget_data_session(uuid,text,text,jsonb,jsonb,uuid[],integer,integer) from public,anon,authenticated;
grant execute on function private.create_widget_data_session(uuid,text,text,jsonb,jsonb,uuid[],integer,integer),public.create_widget_data_session(uuid,text,text,jsonb,jsonb,uuid[],integer,integer) to service_role;

create function private.widget_data_sessions_list() returns jsonb language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(x.row order by x.created_at desc),'[]'::jsonb) from (
   select jsonb_build_object('id',s.id,'title',s.title,'ownerId',s.owner_id,'ownerName',coalesce(p.display_name,p.username,'Nexow'),'widgetId',case when s.owner_id=auth.uid() then s.widget_id else null end,'status',case when s.owner_id=auth.uid() then 'owner' else m.status end) as row,s.created_at
   from public.widget_data_sessions s join public.profiles p on p.id=s.owner_id
   left join public.widget_data_members m on m.session_id=s.id and m.profile_id=auth.uid()
   where private.widget_data_actor() is not null and s.active and private.widget_data_unblocked(s.owner_id,auth.uid()) and (s.owner_id=auth.uid() or m.status in ('pending','active'))
   order by s.created_at desc limit 200
 ) x;
$$;
create function public.widget_data_sessions_list() returns jsonb language sql security invoker set search_path = '' as $$ select private.widget_data_sessions_list(); $$;

create function private.widget_data_info(p_session uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.widget_data_sessions; u uuid := private.widget_data_actor();
begin
  if not private.widget_data_access(p_session,u) then raise exception 'access_revoked' using errcode='42501'; end if;
  select * into s from public.widget_data_sessions where id=p_session;
  return jsonb_build_object('id',s.id,'ownerId',s.owner_id,'widgetId',case when s.owner_id=u then s.widget_id else null end,'title',s.title,'source',s.source,
    'items',(select coalesce(jsonb_agg(to_jsonb(i)),'[]'::jsonb) from public.widget_data_items i where i.session_id=p_session),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('id',m.profile_id,'status',m.status,'name',coalesce(p.display_name,p.username,'Nexow'),'avatarUrl',p.avatar_url)),'[]'::jsonb) from public.widget_data_members m join public.profiles p on p.id=m.profile_id where m.session_id=p_session and (s.owner_id=u or m.status='active' or m.profile_id=u)));
end $$;
create function public.widget_data_info(p_session uuid) returns jsonb language sql security invoker set search_path = '' as $$ select private.widget_data_info(p_session); $$;

-- One transaction validates ALL expected revisions before writing any key.
-- Tombstones retain rev, so deleting then recreating a key cannot bypass CAS.
create function private.widget_data_write(p_session uuid,p_updates jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid:=private.widget_data_actor(); change jsonb; previous public.widget_data_items; result jsonb:='[]'::jsonb; written public.widget_data_items;
begin
  perform 1 from public.widget_data_sessions where id=p_session for update;
  if not private.widget_data_access(p_session,u) then raise exception 'access_revoked' using errcode='42501'; end if;
  if jsonb_typeof(p_updates) is distinct from 'array' or jsonb_array_length(p_updates) not between 1 and 100 or pg_column_size(p_updates)>2097152 then raise exception 'invalid_updates'; end if;
  if (select count(*) from jsonb_array_elements(p_updates))<>(select count(distinct (v->>'kind',v->>'key')) from jsonb_array_elements(p_updates) v) then raise exception 'duplicate_key'; end if;
  for change in select value from jsonb_array_elements(p_updates) loop
    if change->>'kind' not in ('state','store') or char_length(change->>'key') not between 1 and 200 or change->>'key' in ('__proto__','constructor','prototype') or coalesce((change->>'expectedRev')::bigint,-1)<0 then raise exception 'invalid_update'; end if;
    select * into previous from public.widget_data_items where session_id=p_session and kind=change->>'kind' and key=change->>'key';
    if coalesce(previous.rev,0)<>(change->>'expectedRev')::bigint then raise exception 'data_conflict' using errcode='40001'; end if;
  end loop;
  for change in select value from jsonb_array_elements(p_updates) loop
    insert into public.widget_data_items(session_id,kind,key,value,deleted,updated_by)
    values(p_session,change->>'kind',change->>'key',coalesce(change->'value','null'::jsonb),coalesce((change->>'deleted')::boolean,false),u)
    on conflict(session_id,kind,key) do update set value=excluded.value,deleted=excluded.deleted,rev=public.widget_data_items.rev+1,updated_by=u,updated_at=now()
    returning * into written;
    result:=result||jsonb_build_array(to_jsonb(written));
  end loop;
  if (select count(*)>5000 or coalesce(sum(pg_column_size(value)),0)>2097152 from public.widget_data_items where session_id=p_session) then raise exception 'too_many_items'; end if;
  return result;
end $$;
create function public.widget_data_write(p_session uuid,p_updates jsonb) returns jsonb language sql security invoker set search_path = '' as $$ select private.widget_data_write(p_session,p_updates); $$;

create function private.widget_data_command(p_session uuid,p_op text,p_profile uuid default null) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid:=private.widget_data_actor(); s public.widget_data_sessions; peer uuid;
begin
  if u is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into s from public.widget_data_sessions where id=p_session for update;
  if s.id is null or not s.active then raise exception 'access_revoked' using errcode='42501'; end if;
  if p_op in ('revoke','end') then
    if s.owner_id<>u then raise exception 'owner_required' using errcode='42501'; end if;
    if p_op='end' then
      update public.widget_data_sessions set active=false where id=p_session;
      update public.widget_data_members set status='revoked',updated_at=now() where session_id=p_session;
    else
      update public.widget_data_members set status='revoked',updated_at=now() where session_id=p_session and profile_id=p_profile;
    end if;
  elsif p_op='leave' then
    if s.owner_id=u then raise exception 'owner_cannot_leave'; end if;
    update public.widget_data_members set status='left',updated_at=now() where session_id=p_session and profile_id=u;
  elsif p_op='accept' then
    if not private.widget_data_unblocked(s.owner_id,u) or not exists(select 1 from public.profile_friends f where f.profile_a=least(s.owner_id,u) and f.profile_b=greatest(s.owner_id,u)) then raise exception 'not_a_friend' using errcode='42501'; end if;
    update public.widget_data_members set status='active',updated_at=now() where session_id=p_session and profile_id=u and status='pending';
    if not found then raise exception 'no_invitation'; end if;
  else raise exception 'invalid_operation'; end if;
end $$;
create function public.widget_data_command(p_session uuid,p_op text,p_profile uuid default null) returns void language sql security invoker set search_path = '' as $$ select private.widget_data_command(p_session,p_op,p_profile); $$;

grant usage on schema private to authenticated,service_role;
revoke all on function private.widget_data_actor(),private.widget_data_unblocked(uuid,uuid),private.widget_data_access(uuid,uuid) from public,anon;
grant execute on function private.widget_data_actor(),private.widget_data_unblocked(uuid,uuid),private.widget_data_access(uuid,uuid) to authenticated,service_role;
do $$ declare signature text; begin
  foreach signature in array array['widget_data_sessions_list()','widget_data_info(uuid)','widget_data_write(uuid,jsonb)','widget_data_command(uuid,text,uuid)'] loop
    execute 'revoke all on function private.'||signature||' from public,anon';
    execute 'revoke all on function public.'||signature||' from public,anon';
    execute 'grant execute on function private.'||signature||' to authenticated';
    execute 'grant execute on function public.'||signature||' to authenticated';
  end loop;
end $$;
do $$ declare tab text; begin
  foreach tab in array array['widget_data_items','widget_data_members'] loop
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=tab) then
      execute format('alter publication supabase_realtime add table public.%I',tab);
    end if;
  end loop;
end $$;

create function public.widget_data_accessible(p_session uuid) returns boolean language sql security invoker set search_path = '' as $$ select private.widget_data_access(p_session,(select auth.uid())); $$;
revoke all on function public.widget_data_accessible(uuid) from public,anon;
grant execute on function public.widget_data_accessible(uuid) to authenticated;
create function public.widget_data_authorized() returns boolean language sql security invoker set search_path = '' as $$ select private.widget_data_actor() is not null; $$;
revoke all on function public.widget_data_authorized() from public,anon;
grant execute on function public.widget_data_authorized() to authenticated;

create function private.notify_widget_data_invite() returns trigger language plpgsql security definer set search_path='' as $$
declare owner uuid; label text;
begin
 if new.status<>'pending' or (tg_op='UPDATE' and old.status='pending') then return new; end if;
 select owner_id,title into owner,label from public.widget_data_sessions where id=new.session_id;
 insert into public.notification_push_outbox(user_id,actor_id,source_key,category,title,url,data)
 values(new.profile_id,owner,'widget-data-invite:'||new.session_id||':'||new.updated_at::text,'invitations','Widget invitation on Nexow','/?account=inbox&widgetData='||new.session_id,
   jsonb_build_object('widgetDataSessionId',new.session_id,'type','widget_data_invite'))
 on conflict(user_id,source_key) do nothing;
 return new;
end $$;
revoke all on function private.notify_widget_data_invite() from public,anon,authenticated;
create trigger widget_data_invite_push after insert or update on public.widget_data_members for each row execute function private.notify_widget_data_invite();

-- Ending and capturing the final data share the same row lock as writes.
create function private.widget_data_end(p_session uuid,p_source_matches boolean default true) returns jsonb language plpgsql security definer set search_path='' as $$
declare snapshot jsonb; s public.widget_data_sessions; baseline private.widget_data_personal_baselines; expected jsonb; item public.widget_data_items; state jsonb; docs jsonb:='[]'::jsonb; did_apply boolean; version_id text;
begin
 select * into s from public.widget_data_sessions where id=p_session and owner_id=private.widget_data_actor() for update;
 if not found then raise exception 'owner_required' using errcode='42501'; end if;
 select * into baseline from private.widget_data_personal_baselines where session_id=s.id;
 -- An owner may retry a failed local backup without reapplying old personal
 -- values or reactivating guests. No other principal may read an ended share.
 snapshot:=jsonb_build_object('id',s.id,'ownerId',s.owner_id,'widgetId',s.widget_id,'title',s.title,'source',s.source,'items',(select coalesce(jsonb_agg(to_jsonb(i)),'[]'::jsonb) from public.widget_data_items i where i.session_id=s.id),'members','[]'::jsonb);
 if not s.active then return snapshot||jsonb_build_object('personalApplied',coalesce(baseline.applied,false),'personalDocs',case when baseline.applied then private.widget_data_personal_image(s.owner_id,s.widget_id) else '[]'::jsonb end); end if;
 did_apply:=true;
 begin
  select data->>'activeVersionId' into version_id from public.user_docs where user_id=s.owner_id and collection='widget' and doc_id=s.widget_id and not deleted for update;
  if baseline.session_id is null or not coalesce(p_source_matches,false) or version_id is distinct from baseline.source_version or private.widget_data_personal_image(s.owner_id,s.widget_id) is distinct from baseline.docs then raise exception 'personal_data_conflict' using errcode='40001'; end if;
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into state from public.widget_data_items where session_id=s.id and kind='state' and not deleted;
  select d into expected from jsonb_array_elements(baseline.docs) d where d->>'collection'='state' and d->>'docId'=s.widget_id;
  docs:=docs||jsonb_build_array(private.widget_data_personal_cas(s.owner_id,'state',s.widget_id,jsonb_build_object('widgetId',s.widget_id,'state',state),false,expected));
  for item in select * from public.widget_data_items where session_id=s.id and kind='store' order by key loop
   select d into expected from jsonb_array_elements(baseline.docs) d where d->>'collection'='widget-data' and d->>'docId'=s.widget_id||':'||item.key;
   docs:=docs||jsonb_build_array(private.widget_data_personal_cas(s.owner_id,'widget-data',s.widget_id||':'||item.key,
     case when item.deleted then null else jsonb_build_object('widgetId',s.widget_id,'key',item.key,'value',item.value,'updatedAt',floor(extract(epoch from item.updated_at)*1000)) end,item.deleted,expected));
  end loop;
 exception when serialization_failure then did_apply:=false; docs:='[]'::jsonb;
 end;
 update private.widget_data_personal_baselines set applied=did_apply where session_id=s.id;
 perform private.widget_data_command(s.id,'end',null);
 return snapshot||jsonb_build_object('personalApplied',did_apply,'personalDocs',docs);
end $$;
create function public.widget_data_end(p_session uuid,p_source_matches boolean default true) returns jsonb language sql security invoker set search_path='' as $$ select private.widget_data_end(p_session,p_source_matches); $$;
revoke all on function private.widget_data_end(uuid,boolean),public.widget_data_end(uuid,boolean) from public,anon;
grant execute on function private.widget_data_end(uuid,boolean),public.widget_data_end(uuid,boolean) to authenticated;
