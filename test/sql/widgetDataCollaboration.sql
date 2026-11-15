-- Run in an isolated database with the auth/social/user_docs schema and migration.
begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),('00000000-0000-0000-0000-000000000003');
insert into public.profiles(id,username) select id,'data-test-'||right(id::text,1) from auth.users;
insert into auth.sessions(id,user_id) values('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002');
insert into public.profile_friends values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002');
insert into public.user_docs(user_id,collection,doc_id,data) values('00000000-0000-0000-0000-000000000001','widget','todo-private','{}');
insert into public.user_docs(user_id,collection,doc_id,data) values('00000000-0000-0000-0000-000000000001','widget-data','todo-private:task-1','{"widgetId":"todo-private","key":"task-1","value":{"title":"Original"}}');
set local role service_role;
select set_config('test.data_session',public.create_widget_data_session(
 '00000000-0000-0000-0000-000000000001','todo-private','Shared todo','{"code":"export function render(){}"}',
 '[{"kind":"store","key":"task-1","value":{"title":"Original"}}]',array['00000000-0000-0000-0000-000000000002'::uuid],3,1)::text,true);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002","aal":"aal1"}',true);
do $$ begin
 assert (select count(*)=0 from public.widget_data_sessions),'pending invitation cannot read code';
 assert (select count(*)=0 from public.widget_data_items),'pending invitation cannot read data';
 begin
  perform public.widget_data_info(current_setting('test.data_session')::uuid);
  raise exception 'pending source read unexpectedly permitted';
 exception when insufficient_privilege then null; end;
end $$;
select public.widget_data_command(current_setting('test.data_session')::uuid,'accept');
do $$ begin
 assert public.widget_data_accessible(current_setting('test.data_session')::uuid);
 assert (select count(*)=1 from public.widget_data_items),'accepted guest reads data';
 assert not has_table_privilege('authenticated','public.widget_data_sessions','update'),'guests cannot edit frozen code';
 assert not has_function_privilege('authenticated','public.create_widget_data_session(uuid,text,text,jsonb,jsonb,uuid[],integer,integer)','execute'),'cost gates cannot be bypassed';
 perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-1","expectedRev":1,"value":{"title":"Changed by friend"}}]');
 begin
  perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-2","expectedRev":0,"value":true},{"kind":"store","key":"task-1","expectedRev":1,"value":false}]');
  raise exception 'stale edit unexpectedly accepted';
 exception when serialization_failure then null; end;
 assert not exists(select 1 from public.widget_data_items where key='task-2'),'conflicting batch must be atomic';
 perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-2","expectedRev":0,"value":{"title":"Second task"}}]');
 perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-1","expectedRev":2,"deleted":true}]');
 begin
  perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-1","expectedRev":0,"value":false}]');
  raise exception 'deleted key revision reset';
 exception when serialization_failure then null; end;
 begin
  perform public.widget_data_command(current_setting('test.data_session')::uuid,'end');
  raise exception 'guest ended owner session';
 exception when insufficient_privilege then null; end;
end $$;
-- Enrolling MFA must immediately remove aal1 access.
reset role;
insert into auth.mfa_factors(user_id,status) values('00000000-0000-0000-0000-000000000002','verified');
set local role authenticated;
do $$ begin assert not public.widget_data_accessible(current_setting('test.data_session')::uuid); end $$;
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002","aal":"aal2"}',true);
do $$ begin assert public.widget_data_accessible(current_setting('test.data_session')::uuid); end $$;
-- Logout revokes an otherwise unexpired aal2 JWT.
reset role;
delete from auth.sessions where id='10000000-0000-0000-0000-000000000002';
set local role authenticated;
do $$ begin assert not public.widget_data_accessible(current_setting('test.data_session')::uuid); end $$;
reset role;
insert into auth.sessions(id,user_id) values('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
select public.widget_data_command(current_setting('test.data_session')::uuid,'revoke','00000000-0000-0000-0000-000000000002');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000002","aal":"aal2"}',true);
do $$ begin
 assert not public.widget_data_accessible(current_setting('test.data_session')::uuid);
 assert (select count(*)=0 from public.widget_data_items),'revoked guest loses data immediately';
 assert (select status='revoked' from public.widget_data_members where profile_id=auth.uid()),'own tombstone remains visible to close active view';
 begin
  perform public.widget_data_write(current_setting('test.data_session')::uuid,'[{"kind":"store","key":"task-3","expectedRev":0,"value":true}]');
  raise exception 'revoked write accepted';
 exception when insufficient_privilege then null; end;
end $$;
rollback;
