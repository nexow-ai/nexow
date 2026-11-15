-- Isolated regression for the private-data end -> personal-doc CAS boundary.
begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000011'),('00000000-0000-0000-0000-000000000012');
insert into public.profiles(id,username) values('00000000-0000-0000-0000-000000000011','personal-owner'),('00000000-0000-0000-0000-000000000012','personal-friend');
insert into auth.sessions(id,user_id) values('10000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000011'),('10000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000012');
insert into public.profile_friends values('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012');
insert into public.user_docs(user_id,collection,doc_id,data) values
 ('00000000-0000-0000-0000-000000000011','widget','private_w','{"activeVersionId":"v1"}'),
 ('00000000-0000-0000-0000-000000000011','state','private_w','{"widgetId":"private_w","state":{"todos":["Original"]}}'),
 ('00000000-0000-0000-0000-000000000011','widget-data','private_w:task','{"widgetId":"private_w","key":"task","value":"Original task"}'),
 ('00000000-0000-0000-0000-000000000011','widget-data','private_w:remove','{"widgetId":"private_w","key":"remove","value":"Remove me"}'),
 ('00000000-0000-0000-0000-000000000011','widget-data','privateXw:secret','{"widgetId":"privateXw","key":"secret","value":"Unrelated personal value"}');
set local role service_role;
select set_config('test.personal_session',public.create_widget_data_session('00000000-0000-0000-0000-000000000011','private_w','Todo','{"code":"export function render(){}"}',
 '[{"kind":"state","key":"todos","value":["Original"]},{"kind":"store","key":"task","value":"Original task"},{"kind":"store","key":"remove","value":"Remove me"}]',array['00000000-0000-0000-0000-000000000012'::uuid],3,1)::text,true);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000012',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000012","aal":"aal1"}',true);
select public.widget_data_command(current_setting('test.personal_session')::uuid,'accept');
do $$ begin
 assert not has_table_privilege('authenticated','private.widget_data_personal_baselines','select'),'personal before-images are not guest-readable';
 assert not has_function_privilege('authenticated','private.widget_data_personal_image(uuid,text)','execute'),'guests cannot read arbitrary personal images';
 assert not exists(select 1 from information_schema.columns where table_schema='public' and table_name='widget_data_sessions' and column_name in ('personal_before','source_version')),'session rows must not carry personal baselines';
 perform public.widget_data_write(current_setting('test.personal_session')::uuid,'[{"kind":"state","key":"todos","expectedRev":1,"value":["Shared final"]},{"kind":"store","key":"task","expectedRev":1,"value":"Shared task"},{"kind":"store","key":"remove","expectedRev":1,"deleted":true}]');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000011',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000011","aal":"aal1"}',true);
do $$ declare result jsonb; begin
 result:=public.widget_data_end(current_setting('test.personal_session')::uuid);
 assert (result->>'personalApplied')::boolean,'unchanged personal widget applies normally';
 assert (select data->'state'->'todos'='["Shared final"]'::jsonb from public.user_docs where collection='state' and doc_id='private_w');
 assert (select data->>'value'='Shared task' from public.user_docs where collection='widget-data' and doc_id='private_w:task');
 assert (select deleted and data is null from public.user_docs where collection='widget-data' and doc_id='private_w:remove');
 assert (select data->>'value'='Unrelated personal value' from public.user_docs where collection='widget-data' and doc_id='privateXw:secret'),'underscore is a literal part of widget IDs';
 assert (select count(*)=1 from public.user_docs where collection='widget'),'normal success keeps the same widget identity';
 update public.user_docs set data='{"widgetId":"private_w","state":{"todos":["Mobile after end"]}}' where collection='state' and doc_id='private_w';
 result:=public.widget_data_end(current_setting('test.personal_session')::uuid);
 assert (result->>'personalApplied')::boolean,'retry keeps the committed result';
 assert exists(select 1 from jsonb_array_elements(result->'personalDocs') d where d->>'collection'='state' and d->'data'->'state'->'todos'='["Mobile after end"]'::jsonb),'retry hydrates current personal docs, never the old shared snapshot';
 assert (select data->'state'->'todos'='["Mobile after end"]'::jsonb from public.user_docs where collection='state' and doc_id='private_w');
end $$;
set local role service_role;
select set_config('test.personal_session',public.create_widget_data_session('00000000-0000-0000-0000-000000000011','private_w','Todo','{"code":"export function render(){}"}',
 '[{"kind":"state","key":"todos","value":["Mobile after end"]},{"kind":"store","key":"task","value":"Shared task"}]',array['00000000-0000-0000-0000-000000000012'::uuid],3,1)::text,true);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000012',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000012","aal":"aal1"}',true);
select public.widget_data_command(current_setting('test.personal_session')::uuid,'accept');
select public.widget_data_write(current_setting('test.personal_session')::uuid,'[{"kind":"state","key":"todos","expectedRev":1,"value":["Guest last edit"]},{"kind":"store","key":"task","expectedRev":1,"value":"Guest last task"},{"kind":"store","key":"new","expectedRev":0,"value":"Guest new task"}]');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000011',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000011","aal":"aal1"}',true);
-- These are the same personal docs written by mobile state/store endpoints.
update public.user_docs set data='{"widgetId":"private_w","state":{"todos":["Mobile concurrent"]}}' where collection='state' and doc_id='private_w';
update public.user_docs set data='{"widgetId":"private_w","key":"task","value":"Mobile concurrent task"}' where collection='widget-data' and doc_id='private_w:task';
do $$ declare result jsonb; begin
 result:=public.widget_data_end(current_setting('test.personal_session')::uuid);
 assert not (result->>'personalApplied')::boolean and result->'personalDocs'='[]'::jsonb,'conflict must never overwrite personal docs';
 assert (select data->'state'->'todos'='["Mobile concurrent"]'::jsonb from public.user_docs where collection='state' and doc_id='private_w');
 assert (select data->>'value'='Mobile concurrent task' from public.user_docs where collection='widget-data' and doc_id='private_w:task');
 assert not exists(select 1 from public.user_docs where collection='widget-data' and doc_id='private_w:new'),'the entire attempted apply rolls back';
 assert exists(select 1 from jsonb_array_elements(result->'items') i where i->>'key'='todos' and i->'value'='["Guest last edit"]'::jsonb),'shared final data remains available for explicit backup';
 result:=public.widget_data_end(current_setting('test.personal_session')::uuid);
 assert not (result->>'personalApplied')::boolean,'conflict result is stable on retry';
end $$;
set local role service_role;
select set_config('test.personal_session',public.create_widget_data_session('00000000-0000-0000-0000-000000000011','private_w','Todo','{"code":"export function render(){}"}',
 '[{"kind":"state","key":"todos","value":["Mobile concurrent"]},{"kind":"store","key":"task","value":"Mobile concurrent task"}]',array[]::uuid[],3,1)::text,true);
set local role authenticated;
select public.widget_data_write(current_setting('test.personal_session')::uuid,'[{"kind":"state","key":"todos","expectedRev":1,"value":["Shared state"]},{"kind":"store","key":"task","expectedRev":1,"value":"Shared task"}]');
reset role;
-- Inject an interleave after the image check/state write. This makes the
-- per-key CAS fail and proves that the prior state write is rolled back too.
create function pg_temp.interleave_personal_write() returns trigger language plpgsql set search_path='' as $$ begin
 update public.user_docs set data='{"widgetId":"private_w","key":"task","value":"Interleaved personal task"}',origin='other-surface' where collection='widget-data' and doc_id='private_w:task';
 return new;
end $$;
create trigger data_end_interleave before update on public.user_docs for each row when(new.origin='widget-data-end' and new.collection='state') execute function pg_temp.interleave_personal_write();
set local role authenticated;
do $$ declare result jsonb; begin
 result:=public.widget_data_end(current_setting('test.personal_session')::uuid);
 assert not (result->>'personalApplied')::boolean,'CAS must catch a change after the initial comparison';
 assert (select data->'state'->'todos'='["Mobile concurrent"]'::jsonb from public.user_docs where collection='state' and doc_id='private_w'),'partial state apply was rolled back';
 assert (select data->>'value'='Mobile concurrent task' from public.user_docs where collection='widget-data' and doc_id='private_w:task');
end $$;
reset role;
drop trigger data_end_interleave on public.user_docs;
set local role service_role;
do $$ begin
 begin
  perform public.create_widget_data_session('00000000-0000-0000-0000-000000000011','private_w','Todo','{"code":"export function render(){}"}','[]',array[]::uuid[],3,1);
  raise exception 'stale initial personal state accepted';
 exception when serialization_failure then null; end;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000012',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000012","aal":"aal1"}',true);
do $$ begin
 assert not public.widget_data_accessible(current_setting('test.personal_session')::uuid);
 begin perform public.widget_data_end(current_setting('test.personal_session')::uuid); raise exception 'guest read an ended owner snapshot'; exception when insufficient_privilege then null; end;
end $$;
rollback;
