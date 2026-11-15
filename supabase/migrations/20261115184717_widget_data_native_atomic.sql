-- Native creation pins the authoritative source read to its head/version rows.
-- Native closure commits its conflict backup and ended status in ONE transaction.
-- Existing browser RPCs and their local synchronization contract stay unchanged.
alter table private.widget_data_personal_baselines add column native_backup_widget_id text;

create function private.widget_data_source_revision_matches(p_owner uuid,p_widget text,p_revision jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare head public.user_docs; version_doc public.user_docs; version jsonb; selected_id text; child_count integer;
begin
  if jsonb_typeof(p_revision) is distinct from 'object' or jsonb_typeof(p_revision->'source') is distinct from 'object' then return false; end if;
  select * into head from public.user_docs where user_id=p_owner and collection='widget' and doc_id=p_widget and not deleted for update;
  if not found or head.updated_at is distinct from (p_revision->>'headUpdatedAt')::timestamptz
    or head.data->>'activeVersionId' is distinct from p_revision->>'activeVersionId' then return false; end if;
  selected_id:=p_revision->>'versionId';
  if selected_id is null or char_length(selected_id)>200 then return false; end if;
  if p_revision->>'versionDocId' is not null then
    if p_revision->>'versionDocId' <> p_widget||':'||selected_id then return false; end if;
    select * into version_doc from public.user_docs where user_id=p_owner and collection='widget-version' and doc_id=p_revision->>'versionDocId' and not deleted for update;
    if not found or version_doc.updated_at is distinct from (p_revision->>'versionUpdatedAt')::timestamptz then return false; end if;
    version:=version_doc.data->'version';
  else
    -- Legacy inline versions are protected by the same locked head.
    select count(*) into child_count from public.user_docs where user_id=p_owner and collection='widget-version' and left(doc_id,char_length(p_widget)+1)=p_widget||':' and not deleted;
    if child_count>0 then return false; end if;
    select v into version from jsonb_array_elements(case when jsonb_typeof(head.data->'versions')='array' then head.data->'versions' else '[]'::jsonb end) v where v->>'id'=selected_id limit 1;
  end if;
  return version is not null and version->>'id'=selected_id and
    jsonb_build_object('code',version->'code','files',case when jsonb_typeof(version->'files')='array' and jsonb_array_length(version->'files')>0 then version->'files' else 'null'::jsonb end)=p_revision->'source';
end $$;
revoke all on function private.widget_data_source_revision_matches(uuid,text,jsonb) from public,anon,authenticated;

create function private.create_widget_data_session_native(p_owner uuid,p_widget text,p_title text,p_source jsonb,p_items jsonb,p_profiles uuid[],p_seat_limit integer,p_session_limit integer,p_revision jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  -- Match the legacy creator's ordering before acquiring head/version locks.
  perform pg_advisory_xact_lock(hashtextextended('widget-data:'||p_owner::text,0));
  if not private.widget_data_source_revision_matches(p_owner,p_widget,p_revision) then
    raise exception 'source_conflict' using errcode='40001';
  end if;
  return private.create_widget_data_session(p_owner,p_widget,p_title,p_source,p_items,p_profiles,p_seat_limit,p_session_limit);
end $$;
create function public.create_widget_data_session_native(p_owner uuid,p_widget text,p_title text,p_source jsonb,p_items jsonb,p_profiles uuid[],p_seat_limit integer,p_session_limit integer,p_revision jsonb)
returns uuid language sql security invoker set search_path='' as $$ select private.create_widget_data_session_native(p_owner,p_widget,p_title,p_source,p_items,p_profiles,p_seat_limit,p_session_limit,p_revision); $$;
revoke all on function private.create_widget_data_session_native(uuid,text,text,jsonb,jsonb,uuid[],integer,integer,jsonb),public.create_widget_data_session_native(uuid,text,text,jsonb,jsonb,uuid[],integer,integer,jsonb) from public,anon,authenticated;
grant execute on function private.create_widget_data_session_native(uuid,text,text,jsonb,jsonb,uuid[],integer,integer,jsonb),public.create_widget_data_session_native(uuid,text,text,jsonb,jsonb,uuid[],integer,integer,jsonb) to service_role;

create function private.widget_data_end_native(p_session uuid,p_source_matches boolean default true,p_backup_title text default null,p_revision jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.widget_data_sessions; snapshot jsonb; backup_id text; version_id text; title text; millis bigint; state jsonb; item jsonb; source_ok boolean:=false;
begin
  -- Match legacy end/write ordering: session first, THEN personal head/version.
  select * into s from public.widget_data_sessions where id=p_session and owner_id=private.widget_data_actor() for update;
  if not found then raise exception 'owner_required' using errcode='42501'; end if;
  select native_backup_widget_id into backup_id from private.widget_data_personal_baselines where session_id=s.id;
  if s.active and coalesce(p_source_matches,false) then
    source_ok:=private.widget_data_source_revision_matches(s.owner_id,s.widget_id,p_revision);
  end if;
  snapshot:=private.widget_data_end(s.id,source_ok);
  if coalesce((snapshot->>'personalApplied')::boolean,false) or backup_id is not null then
    return snapshot||jsonb_build_object('backupWidgetId',backup_id);
  end if;
  backup_id:=gen_random_uuid()::text;
  version_id:=gen_random_uuid()::text;
  title:=left(coalesce(nullif(btrim(p_backup_title),''),left(s.title,100)||' — shared backup'),120);
  millis:=floor(extract(epoch from clock_timestamp())*1000);
  -- Plain INSERT with new IDs: retry never rewrites a backup edited elsewhere.
  insert into public.user_docs(user_id,collection,doc_id,data,deleted,origin) values
    (s.owner_id,'widget-version',backup_id||':'||version_id,jsonb_build_object('widgetId',backup_id,'version',jsonb_build_object('id',version_id,'prompt',title,'code',s.source->'code','createdAt',millis,'provenance',jsonb_build_object('origin','import'))||case when s.source ? 'files' then jsonb_build_object('files',s.source->'files') else '{}'::jsonb end),false,'widget-data-backup'),
    (s.owner_id,'widget',backup_id,jsonb_build_object('widgetId',backup_id,'versions','[]'::jsonb,'activeVersionId',version_id,'meta',jsonb_build_object('title',title),'lineage',jsonb_build_object('id',gen_random_uuid()::text,'createdAt',millis)),false,'widget-data-backup');
  select coalesce(jsonb_object_agg(i->>'key',i->'value'),'{}'::jsonb) into state from jsonb_array_elements(snapshot->'items') i where i->>'kind'='state' and not (i->>'deleted')::boolean;
  insert into public.user_docs(user_id,collection,doc_id,data,deleted,origin) values
    (s.owner_id,'state',backup_id,jsonb_build_object('widgetId',backup_id,'state',state),false,'widget-data-backup');
  for item in select i from jsonb_array_elements(snapshot->'items') i where i->>'kind'='store' and not (i->>'deleted')::boolean loop
    insert into public.user_docs(user_id,collection,doc_id,data,deleted,origin) values
      (s.owner_id,'widget-data',backup_id||':'||(item->>'key'),jsonb_build_object('widgetId',backup_id,'key',item->'key','value',item->'value','updatedAt',floor(extract(epoch from (item->>'updated_at')::timestamptz)*1000)),false,'widget-data-backup');
  end loop;
  update private.widget_data_personal_baselines set native_backup_widget_id=backup_id where session_id=s.id;
  if not found then raise exception 'Missing personal baseline'; end if;
  return snapshot||jsonb_build_object('backupWidgetId',backup_id);
end $$;
create function public.widget_data_end_native(p_session uuid,p_source_matches boolean default true,p_backup_title text default null,p_revision jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$ select private.widget_data_end_native(p_session,p_source_matches,p_backup_title,p_revision); $$;
revoke all on function private.widget_data_end_native(uuid,boolean,text,jsonb),public.widget_data_end_native(uuid,boolean,text,jsonb) from public,anon;
grant execute on function private.widget_data_end_native(uuid,boolean,text,jsonb),public.widget_data_end_native(uuid,boolean,text,jsonb) to authenticated;
