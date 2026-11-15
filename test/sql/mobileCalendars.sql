-- Run with psql -v ON_ERROR_STOP=1 in an empty disposable database.
-- Existing cluster roles: anon, authenticated, service_role (as in Supabase).
begin;
create schema auth;
create schema private;
create publication supabase_realtime;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function public.session_meets_mfa() returns boolean language sql stable as $$ select coalesce(current_setting('test.mfa',true),'true') = 'true' $$;
create table public.profiles(id uuid primary key);
create table public.profile_follows(follower_id uuid, following_id uuid);
create table public.profile_friends(profile_a uuid, profile_b uuid);
create table public.profile_blocks(blocker_id uuid, blocked_id uuid);
create table public.dm_groups(id uuid primary key, creator_id uuid, title text, last_message_at timestamptz, last_message_preview text, last_message_sender_id uuid);
create table public.dm_group_members(group_id uuid, profile_id uuid, added_by uuid, primary key(group_id,profile_id));
create table public.dm_group_messages(id uuid default gen_random_uuid(), group_id uuid, sender_id uuid, body text);
create table public.dm_messages(id uuid default gen_random_uuid(), sender_id uuid, recipient_id uuid, body text);
create function public.can_dm(p_sender uuid,p_recipient uuid) returns boolean language sql stable security definer set search_path='' as $$
select p_sender is not null and p_recipient is not null and p_sender <> p_recipient
and exists(select 1 from public.profile_follows where follower_id=p_recipient and following_id=p_sender)
and not exists(select 1 from public.profile_blocks where (blocker_id=p_sender and blocked_id=p_recipient) or (blocker_id=p_recipient and blocked_id=p_sender));
$$;
-- The established send RPC is isolated here; record its arguments to verify
-- the calendar uses the same announcement mark and rolls back a failed send.
create function public.send_direct_message_media(p_recipient uuid,p_body text,p_attachments jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
 if current_setting('test.send_fail',true)='true' then raise exception 'send failed'; end if;
 if not public.can_dm(auth.uid(),p_recipient) then raise exception 'cannot dm' using errcode='42501'; end if;
 insert into public.dm_messages(sender_id,recipient_id,body) values(auth.uid(),p_recipient,p_body) returning id into v_id;
 return v_id;
end $$;
create function private.is_dm_group_member(g uuid,p uuid) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from public.dm_group_members where group_id=g and profile_id=p)$$;
grant usage on schema auth,private to authenticated;
grant execute on function auth.uid(),public.session_meets_mfa(),private.is_dm_group_member(uuid,uuid) to authenticated;
\ir ../../supabase/migrations/0184_dm_group_events.sql
\ir ../../supabase/migrations/20261114132829_mobile_group_management.sql
\ir ../../supabase/migrations/20261114134136_direct_message_calendar.sql
create table public.test_event_revisions(table_name text, event_id uuid);
create function private.record_test_revision() returns trigger language plpgsql security definer set search_path='' as $$begin insert into public.test_event_revisions values(tg_table_name,new.id); return null; end$$;
create trigger test_direct_revision after update on public.dm_events for each row execute function private.record_test_revision();
create trigger test_group_revision after update on public.dm_group_events for each row execute function private.record_test_revision();
insert into profiles select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,15) i;
insert into profile_follows values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
insert into profile_friends select '00000000-0000-4000-8000-000000000001', id from profiles where id <> '00000000-0000-4000-8000-000000000001';
insert into dm_groups(id,creator_id,title) values('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','Crew');
insert into dm_group_members select '10000000-0000-4000-8000-000000000001',id,null from profiles where id in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
set role authenticated;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
select public.create_dm_event('00000000-0000-4000-8000-000000000002','Dinner','2026-11-14','2026-11-14') as direct_event \gset
select public.create_dm_group_event('10000000-0000-4000-8000-000000000001','Trip','2026-11-14','2026-11-15') as group_event \gset
select set_config('test.direct_event', :'direct_event', true);
select set_config('test.group_event', :'group_event', true);
-- The invitee sees exactly their pair and can register without being creator.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
do $$begin
 if (select count(*) from dm_events) <> 1 then raise exception 'invitee cannot read event'; end if;
end$$;
insert into dm_event_attendees values(:'direct_event','00000000-0000-4000-8000-000000000002',now());
insert into dm_group_event_attendees values(:'group_event','00000000-0000-4000-8000-000000000002',now());
do $$begin
 if (select count(*) from dm_event_attendees)<>1 then raise exception 'attendance missing'; end if;
 update dm_events set title='Hijack' where id=current_setting('test.direct_event')::uuid;
 if found then raise exception 'invitee edited another event'; end if;
 begin
   insert into dm_event_attendees(event_id,profile_id) values(current_setting('test.direct_event')::uuid,'00000000-0000-4000-8000-000000000001');
   raise exception 'registered another user';
 exception when insufficient_privilege then null; end;
 begin
   perform public.manage_dm_group('10000000-0000-4000-8000-000000000001','Hijack','{}','{}');
   raise exception 'member managed group';
 exception when insufficient_privilege then null; end;
end$$;
-- A third party sees neither events nor attendance, and cannot join.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
do $$begin
 if exists(select 1 from dm_events) or exists(select 1 from dm_event_attendees) then raise exception 'third-party read'; end if;
 begin
   insert into dm_event_attendees(event_id,profile_id) values(current_setting('test.direct_event')::uuid,auth.uid());
   raise exception 'third-party joined';
 exception when insufficient_privilege then null; end;
end$$;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
-- Invalid dates and failed announcements must not leave orphan events.
set test.send_fail='true';
do $$begin
 begin
  perform public.create_dm_event('00000000-0000-4000-8000-000000000002','Failed','2026-11-14','2026-11-14');
  raise exception 'send did not fail';
 exception when others then if sqlerrm <> 'send failed' then raise; end if; end;
 if (select count(*) from dm_events)<>1 then raise exception 'orphan event after failed send'; end if;
end$$;
set test.send_fail='false';
set test.mfa='false';
do $$begin
 if exists(select 1 from dm_events) or exists(select 1 from dm_event_attendees) then raise exception 'MFA read bypass'; end if;
 begin
  perform public.create_dm_event('00000000-0000-4000-8000-000000000002','MFA','2026-11-14','2026-11-14');
  raise exception 'MFA create bypass';
 exception when insufficient_privilege then null; end;
end$$;
set test.mfa='true';
-- Group membership limits are atomic and preserve the existing creator.
select public.manage_dm_group('10000000-0000-4000-8000-000000000001','Weekend crew',array['00000000-0000-4000-8000-000000000003'::uuid],'{}');
do $$begin
 begin
  perform public.manage_dm_group('10000000-0000-4000-8000-000000000001','Bad','{}',array[auth.uid()]);
  raise exception 'creator removed';
 exception when others then if sqlerrm <> 'cannot_remove_creator' then raise; end if; end;
end$$;
-- Removing a group member also clears their registration in that group.
select public.manage_dm_group('10000000-0000-4000-8000-000000000001','Weekend crew','{}',array['00000000-0000-4000-8000-000000000002'::uuid]);
do $$begin
 if exists(select 1 from dm_group_event_attendees where profile_id='00000000-0000-4000-8000-000000000002') then raise exception 'removed member still registered'; end if;
end$$;
do $$begin
 begin
  perform public.manage_dm_group('10000000-0000-4000-8000-000000000001','Overflow',
    array(select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(4,15) i),'{}');
  raise exception 'member cap bypassed';
 exception when others then if sqlerrm <> 'too_many_members' then raise; end if; end;
end$$;
reset role;
-- Both attendance triggers really touch the parent row, even for non-creators.
do $$begin
 if not exists(select 1 from test_event_revisions where table_name='dm_events' and event_id=current_setting('test.direct_event')::uuid) then raise exception 'attendance did not touch direct event'; end if;
 if not exists(select 1 from test_event_revisions where table_name='dm_group_events' and event_id=current_setting('test.group_event')::uuid) then raise exception 'attendance did not touch group event'; end if;
 if not exists(select 1 from dm_messages where body like E'📅 Dinner\n#event:%') then raise exception 'bad announcement mark'; end if;
end$$;
insert into profile_blocks values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
set role authenticated;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$begin
 if exists(select 1 from dm_events) or exists(select 1 from dm_event_attendees) then raise exception 'blocked pair can read'; end if;
 begin
  perform public.create_dm_event('00000000-0000-4000-8000-000000000002','Blocked','2026-11-14','2026-11-14');
  raise exception 'blocked pair can create';
 exception when insufficient_privilege then null; end;
end$$;
reset role;
rollback;
