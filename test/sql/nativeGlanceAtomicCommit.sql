-- Run against a disposable database with the native_glance migration applied.
-- The transaction leaves existing fixture rows unchanged.
begin;
insert into public.user_docs(user_id,collection,doc_id,data,deleted)
values ('00000000-0000-0000-0000-00000000a701','widget','native-atomic-regression','{"activeVersionId":"v1"}',false)
on conflict(user_id,collection,doc_id) do update set data=excluded.data,deleted=false;
delete from public.user_docs
where user_id='00000000-0000-0000-0000-00000000a701' and doc_id='native-atomic-regression'
  and collection in ('glance','native-glance-refresh');

do $$
declare
  owner_id uuid := '00000000-0000-0000-0000-00000000a701';
  widget_id text := 'native-atomic-regression';
  first_value jsonb := '{"v":1,"template":"metric","value":"1","updatedAt":1000}';
  newer_value jsonb := '{"v":1,"template":"metric","value":"2","updatedAt":1500}';
  corrected_value jsonb := '{"v":1,"template":"metric","value":"corrected","updatedAt":1500}';
  metadata jsonb;
  stored jsonb;
  version_origin text;
begin
  if has_function_privilege('anon','public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)','EXECUTE')
    or has_function_privilege('authenticated','public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)','EXECUTE')
    or has_function_privilege('authenticated','private.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)','EXECUTE')
    or has_function_privilege('anon','public.native_glance_attempt(uuid,text,text,numeric)','EXECUTE')
    or has_function_privilege('authenticated','private.native_glance_attempt(uuid,text,text,numeric)','EXECUTE')
  then raise exception 'Native source commit is exposed to a client role'; end if;
  if not has_function_privilege('service_role','public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)','EXECUTE')
    or not has_function_privilege('service_role','public.native_glance_attempt(uuid,text,text,numeric)','EXECUTE')
  then raise exception 'Service role cannot commit validated native sources'; end if;
  if (select prosecdef from pg_proc where oid='public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)'::regprocedure)
    or not (select prosecdef from pg_proc where oid='private.native_glance_commit(uuid,text,text,jsonb,numeric,numeric)'::regprocedure)
  then raise exception 'Public wrapper/private definer boundary changed'; end if;

  if not public.native_glance_attempt(owner_id,widget_id,'v1',2000) then raise exception 'Attempt failed'; end if;
  if public.native_glance_commit(owner_id,widget_id,'v1',first_value,1000,2000) <> 'updated' then raise exception 'First commit failed'; end if;
  if public.native_glance_commit(owner_id,widget_id,'v1',first_value,1000,2000) <> 'unchanged' then raise exception 'Identical commit is not idempotent'; end if;
  select data,origin into stored,version_origin from public.user_docs where user_id=owner_id and collection='glance' and doc_id=widget_id;
  if stored <> first_value or version_origin <> 'native-glance:v1' then raise exception 'Version provenance was not committed'; end if;
  if public.native_glance_commit('00000000-0000-0000-0000-00000000a702',widget_id,'v1',first_value,1000,2000) <> 'unsupported'
    then raise exception 'Wrong owner accepted'; end if;

  perform public.native_glance_attempt(owner_id,widget_id,'v1',3000);
  if public.native_glance_commit(owner_id,widget_id,'v1',newer_value,1500,3000) <> 'updated' then raise exception 'New source failed'; end if;
  if public.native_glance_commit(owner_id,widget_id,'v1',first_value,1000,4000) <> 'stale' then raise exception 'Older source accepted'; end if;
  if public.native_glance_commit(owner_id,widget_id,'v1',corrected_value,1500,2500) <> 'stale' then raise exception 'Older attempt with same source clock accepted'; end if;
  -- Even a delayed attempt claim must preserve the later source and attempt.
  perform public.native_glance_attempt(owner_id,widget_id,'v1',1000);
  select data into metadata from public.user_docs where user_id=owner_id and collection='native-glance-refresh' and doc_id=widget_id;
  select data into stored from public.user_docs where user_id=owner_id and collection='glance' and doc_id=widget_id;
  if metadata->>'sourceUpdatedAt' <> '1500' or metadata->>'attemptedAt' <> '3000' or stored <> newer_value
    then raise exception 'Delayed callback regressed native cache'; end if;

  update public.user_docs set data='{"activeVersionId":"v2"}' where user_id=owner_id and collection='widget' and doc_id=widget_id;
  if public.native_glance_attempt(owner_id,widget_id,'v1',5000) or public.native_glance_commit(owner_id,widget_id,'v1',first_value,1000,5000) <> 'unsupported'
    then raise exception 'Old version accepted after head replacement'; end if;
  perform public.native_glance_attempt(owner_id,widget_id,'v2',6000);
  if public.native_glance_commit(owner_id,widget_id,'v2',first_value,1000,6000) <> 'updated' then raise exception 'New version could not start a new source lineage'; end if;
  update public.user_docs set deleted=true where user_id=owner_id and collection='widget' and doc_id=widget_id;
  if public.native_glance_commit(owner_id,widget_id,'v2',newer_value,1500,7000) <> 'unsupported' then raise exception 'Deleted head accepted'; end if;
end;
$$;

-- Exercise the actual public-invoker -> private-definer call as service_role.
set local role service_role;
select public.native_glance_attempt('00000000-0000-0000-0000-00000000a701','native-atomic-regression','v2',8000) as deleted_head_is_false;
reset role;
rollback;
