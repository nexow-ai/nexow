-- Isolated DB fixture; no push transport is contacted.
begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into public.profiles(id,username) select id,'push-test-'||right(id::text,1) from auth.users;
insert into public.profile_notifications(id,recipient_id,actor_id,type) values
 ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','like');
insert into public.dm_messages(id,recipient_id,sender_id,conversation_id) values
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000020');
insert into public.widget_build_jobs(id,user_id,widget_id,status) values
 ('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000001','widget-test','queued');
update public.widget_build_jobs set status='running';
update public.widget_build_jobs set status='done';
do $$ begin
 assert (select count(*)=4 from public.notification_push_outbox), 'one start, one result, one DM, one like';
 assert (select count(*)=1 from public.notification_push_outbox where category='likes');
 assert not has_function_privilege('authenticated','public.claim_notification_push(integer)','execute');
 assert not has_table_privilege('authenticated','public.notification_push_outbox','select');
end $$;
-- Blocking after enqueue must prevent the pending social/DM push too.
insert into public.profile_blocks values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002');
set local role service_role;
do $$ declare claimed int; begin
 select count(*) into claimed from public.claim_notification_push(20);
 assert claimed=2, 'only own builds may be claimed after a block';
 select count(*) into claimed from public.claim_notification_push(20);
 assert claimed=0, 'a concurrent tick cannot claim a live lease twice';
end $$;
reset role;
-- Preference writes must remain scoped to the session owner.
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
insert into public.user_notification_preferences(user_id,preferences) values(auth.uid(),'{"likes":false}');
do $$ begin
 begin
  insert into public.user_notification_preferences(user_id,preferences) values('00000000-0000-0000-0000-000000000002','{}');
  raise exception 'cross-account preference insert unexpectedly succeeded';
 exception when insufficient_privilege then null;
 end;
 assert (select count(*)=1 from public.user_notification_preferences);
end $$;
rollback;
