-- Native source-read CAS and all-or-nothing conflict backups.
begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000021'),('00000000-0000-0000-0000-000000000022');
insert into public.profiles(id,username) values('00000000-0000-0000-0000-000000000021','native-owner'),('00000000-0000-0000-0000-000000000022','native-friend');
insert into auth.sessions(id,user_id) values('10000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000021'),('10000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000022');
insert into public.profile_friends values('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000022');
insert into public.user_docs(user_id,collection,doc_id,data) values
 ('00000000-0000-0000-0000-000000000021','widget','native_w','{"widgetId":"native_w","activeVersionId":"v1"}'),
 ('00000000-0000-0000-0000-000000000021','widget-version','native_w:v1','{"widgetId":"native_w","version":{"id":"v1","code":"export function render(){}","createdAt":1,"files":[]}}'),
 ('00000000-0000-0000-0000-000000000021','state','native_w','{"widgetId":"native_w","state":{"todos":["Original"]}}'),
 ('00000000-0000-0000-0000-000000000021','widget-data','native_w:task','{"widgetId":"native_w","key":"task","value":"Original task"}');
create function pg_temp.native_revision() returns jsonb language sql as $$
 select jsonb_build_object('headUpdatedAt',h.updated_at,'activeVersionId',h.data->>'activeVersionId','versionId','v1','versionDocId',v.doc_id,'versionUpdatedAt',v.updated_at,'source',jsonb_build_object('code',v.data->'version'->'code','files',null))
 from public.user_docs h join public.user_docs v on v.user_id=h.user_id and v.collection='widget-version' and v.doc_id='native_w:v1' where h.user_id='00000000-0000-0000-0000-000000000021' and h.collection='widget' and h.doc_id='native_w';
$$;
select set_config('test.native_revision',pg_temp.native_revision()::text,true);
-- Simulate a build or in-place source edit completing between embed read and RPC.
update public.user_docs set data=jsonb_set(data,'{activeVersionId}','"v2"') where collection='widget' and doc_id='native_w';
set local role service_role;
do $$ begin
 begin
  perform public.create_widget_data_session_native('00000000-0000-0000-0000-000000000021','native_w','Tasks','{"code":"export function render(){}"}','[{"kind":"state","key":"todos","value":["Original"]},{"kind":"store","key":"task","value":"Original task"}]',array['00000000-0000-0000-0000-000000000022'::uuid],3,1,current_setting('test.native_revision')::jsonb);
  raise exception 'Changed source accepted';
 exception when serialization_failure then null; end;
 assert not exists(select 1 from public.widget_data_sessions),'failed create leaves no invitation or session';
end $$;
reset role;
update public.user_docs set data=jsonb_set(data,'{activeVersionId}','"v1"') where collection='widget' and doc_id='native_w';
select set_config('test.native_revision',pg_temp.native_revision()::text,true);
update public.user_docs set data=jsonb_set(data,'{version,code}','"export function render(){return 2}"') where collection='widget-version' and doc_id='native_w:v1';
set local role service_role;
do $$ begin
 begin
  perform public.create_widget_data_session_native('00000000-0000-0000-0000-000000000021','native_w','Tasks','{"code":"export function render(){}"}','[{"kind":"state","key":"todos","value":["Original"]},{"kind":"store","key":"task","value":"Original task"}]',array[]::uuid[],3,1,current_setting('test.native_revision')::jsonb);
  raise exception 'Same-ID source mutation accepted';
 exception when serialization_failure then null; end;
end $$;
reset role;
update public.user_docs set data=jsonb_set(data,'{version,code}','"export function render(){}"') where collection='widget-version' and doc_id='native_w:v1';
select set_config('test.native_revision',pg_temp.native_revision()::text,true);
set local role service_role;
select set_config('test.native_session',public.create_widget_data_session_native('00000000-0000-0000-0000-000000000021','native_w','Tasks','{"code":"export function render(){}"}','[{"kind":"state","key":"todos","value":["Original"]},{"kind":"store","key":"task","value":"Original task"}]',array['00000000-0000-0000-0000-000000000022'::uuid],3,1,current_setting('test.native_revision')::jsonb)::text,true);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000022","aal":"aal1"}',true);
select public.widget_data_command(current_setting('test.native_session')::uuid,'accept');
do $$ begin
 assert not has_function_privilege('authenticated','public.create_widget_data_session_native(uuid,text,text,jsonb,jsonb,uuid[],integer,integer,jsonb)','execute'),'clients cannot bypass server tier/seed checks';
 assert not has_function_privilege('anon','public.widget_data_end_native(uuid,boolean,text,jsonb)','execute');
 begin perform public.widget_data_end_native(current_setting('test.native_session')::uuid,false,'Forged backup');raise exception 'guest ended share';exception when insufficient_privilege then null;end;
 perform public.widget_data_write(current_setting('test.native_session')::uuid,'[{"kind":"state","key":"todos","expectedRev":1,"value":["Shared final"]},{"kind":"store","key":"task","expectedRev":1,"value":"Shared task"}]');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',true);
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000021","aal":"aal1"}',true);
do $$ declare result jsonb; begin
 result:=public.widget_data_end_native(current_setting('test.native_session')::uuid,true,'unused',current_setting('test.native_revision')::jsonb);
 assert (result->>'personalApplied')::boolean and result->'backupWidgetId'='null'::jsonb,'normal closure keeps original without a backup';
 assert result->>'ownerId'='00000000-0000-0000-0000-000000000021';
 assert (select data->'state'->'todos'='["Shared final"]'::jsonb from public.user_docs where collection='state' and doc_id='native_w');
 assert (select count(*)=1 from public.user_docs where collection='widget');
 assert (public.widget_data_end_native(current_setting('test.native_session')::uuid,false)->>'personalApplied')::boolean,'normal retry never makes an extra backup';
end $$;
reset role;
select set_config('test.native_revision',pg_temp.native_revision()::text,true);
set local role service_role;
select set_config('test.native_session',public.create_widget_data_session_native('00000000-0000-0000-0000-000000000021','native_w','Tasks','{"code":"export function render(){}"}','[{"kind":"state","key":"todos","value":["Shared final"]},{"kind":"store","key":"task","value":"Shared task"}]',array['00000000-0000-0000-0000-000000000022'::uuid],3,1,current_setting('test.native_revision')::jsonb)::text,true);
set local role authenticated;
select public.widget_data_write(current_setting('test.native_session')::uuid,'[{"kind":"state","key":"todos","expectedRev":1,"value":["Shared newer"]},{"kind":"store","key":"task","expectedRev":1,"value":"Shared newer task"}]');
update public.user_docs set data='{"widgetId":"native_w","state":{"todos":["Personal concurrent"]}}' where collection='state' and doc_id='native_w';
reset role;
-- A failure in ANY backup row must roll back guest revocation, ended status,
-- all backup rows, and the retained backup ID together.
create function pg_temp.fail_native_backup() returns trigger language plpgsql as $$ begin if new.origin='widget-data-backup' and new.collection='state' then raise exception 'injected backup quota failure' using errcode='53000';end if;return new;end;$$;
create trigger fail_native_backup before insert on public.user_docs for each row execute function pg_temp.fail_native_backup();
set local role authenticated;
do $$ begin
 begin perform public.widget_data_end_native(current_setting('test.native_session')::uuid,true,'Tasks — shared backup',current_setting('test.native_revision')::jsonb);raise exception 'backup failure swallowed';exception when insufficient_resources then null;end;
 assert exists(select 1 from jsonb_array_elements(public.widget_data_sessions_list()) s where s->>'id'=current_setting('test.native_session')),'failed backup keeps share in native inbox';
 assert (select count(*)=1 from public.user_docs where collection='widget'),'no partial backup';
end $$;
reset role;
do $$ begin
 assert (select active from public.widget_data_sessions where id=current_setting('test.native_session')::uuid);
 assert (select native_backup_widget_id is null from private.widget_data_personal_baselines where session_id=current_setting('test.native_session')::uuid);
end $$;
drop trigger fail_native_backup on public.user_docs;
set local role authenticated;
do $$ declare result jsonb; backup text; begin
 result:=public.widget_data_end_native(current_setting('test.native_session')::uuid,true,'Tasks — shared backup',current_setting('test.native_revision')::jsonb);backup:=result->>'backupWidgetId';
 assert not (result->>'personalApplied')::boolean and backup is not null;
 assert (select data->'state'->'todos'='["Personal concurrent"]'::jsonb from public.user_docs where collection='state' and doc_id='native_w'),'conflict preserves personal version';
 assert (select data->'state'->'todos'='["Shared newer"]'::jsonb from public.user_docs where collection='state' and doc_id=backup),'backup includes final shared state';
 assert (select data->>'value'='Shared newer task' from public.user_docs where collection='widget-data' and doc_id=backup||':task');
 assert (select data->'meta'->>'title'='Tasks — shared backup' from public.user_docs where collection='widget' and doc_id=backup);
 assert (select data->'version'->>'code'='export function render(){}' from public.user_docs where collection='widget-version' and left(doc_id,char_length(backup)+1)=backup||':');
 update public.user_docs set data='{"widgetId":"edited","state":{"todos":["Edited backup after end"]}}' where collection='state' and doc_id=backup;
 result:=public.widget_data_end_native(current_setting('test.native_session')::uuid,false,'Different title');
 assert result->>'backupWidgetId'=backup,'retry after closed session returns same durable ID';
 assert (select data->'state'->'todos'='["Edited backup after end"]'::jsonb from public.user_docs where collection='state' and doc_id=backup),'retry never rewrites an edited backup';
 assert (select count(*)=2 from public.user_docs where collection='widget');
end $$;
reset role;
-- Even an in-place edit that retains activeVersionId must not pass the source
-- comparison made by HTTP before the locked closure RPC.
select set_config('test.native_revision',pg_temp.native_revision()::text,true);
set local role service_role;
select set_config('test.native_session',public.create_widget_data_session_native('00000000-0000-0000-0000-000000000021','native_w','Tasks','{"code":"export function render(){}"}','[{"kind":"state","key":"todos","value":["Personal concurrent"]},{"kind":"store","key":"task","value":"Shared task"}]',array[]::uuid[],3,1,current_setting('test.native_revision')::jsonb)::text,true);
reset role;
update public.user_docs set data=jsonb_set(data,'{version,code}','"export function render(){return 3}"') where collection='widget-version' and doc_id='native_w:v1';
set local role authenticated;
do $$ declare result jsonb; begin
 result:=public.widget_data_end_native(current_setting('test.native_session')::uuid,true,null,current_setting('test.native_revision')::jsonb);
 assert not (result->>'personalApplied')::boolean and result->>'backupWidgetId' is not null,'same-ID source race preserves both versions';
 assert (select data->'version'->>'code'='export function render(){return 3}' from public.user_docs where collection='widget-version' and doc_id='native_w:v1');
end $$;
reset role;
insert into auth.mfa_factors values('00000000-0000-0000-0000-000000000021','verified');
set local role authenticated;
do $$ begin
 begin perform public.widget_data_end_native(current_setting('test.native_session')::uuid);raise exception 'AAL1 bypassed MFA';exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claims','{"session_id":"10000000-0000-0000-0000-000000000021","aal":"aal2"}',true);
select public.widget_data_end_native(current_setting('test.native_session')::uuid);
reset role;
delete from auth.sessions where user_id='00000000-0000-0000-0000-000000000021';
set local role authenticated;
do $$ begin
 begin perform public.widget_data_end_native(current_setting('test.native_session')::uuid);raise exception 'revoked login session read backup';exception when insufficient_privilege then null;end;
end $$;
rollback;
