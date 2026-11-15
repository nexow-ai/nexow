-- A native refresh is a source read, not permission to write arbitrary widget data.
-- Only the server may commit its validated summary. Lock the widget head so a
-- deleted/replaced version and a delayed source callback have one serial order.
create or replace function private.native_glance_attempt(
  p_user uuid, p_widget text, p_version text, p_attempted_at numeric
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  head jsonb;
  metadata jsonb;
  attempted numeric;
begin
  if p_user is null or p_widget is null or p_version is null or p_version = ''
    or p_attempted_at is null or not (p_attempted_at > 0 and p_attempted_at < 1e16)
  then raise exception 'invalid native refresh attempt' using errcode = '22023'; end if;
  select data into head from public.user_docs
    where user_id = p_user and collection = 'widget' and doc_id = p_widget and deleted = false
    for update;
  if not found or head->>'activeVersionId' is distinct from p_version then return false; end if;
  select data into metadata from public.user_docs
    where user_id = p_user and collection = 'native-glance-refresh' and doc_id = p_widget for update;
  attempted := case when jsonb_typeof(metadata->'attemptedAt') = 'number'
    then (metadata->>'attemptedAt')::numeric else 0 end;
  metadata := jsonb_build_object(
    'attemptedAt', greatest(p_attempted_at, attempted), 'versionId', p_version,
    'sourceUpdatedAt', case when metadata->>'versionId' = p_version then metadata->'sourceUpdatedAt' else 'null'::jsonb end
  );
  insert into public.user_docs(user_id, collection, doc_id, data, deleted, origin)
    values(p_user, 'native-glance-refresh', p_widget, metadata, false, 'native-glance-refresh')
    on conflict(user_id, collection, doc_id) do update
      set data = excluded.data, deleted = false, origin = excluded.origin;
  return true;
end;
$$;

create or replace function private.native_glance_commit(
  p_user uuid, p_widget text, p_version text, p_glance jsonb, p_source_updated_at numeric, p_attempted_at numeric
) returns text language plpgsql security definer set search_path = '' as $$
declare
  head jsonb;
  metadata jsonb;
  stored jsonb;
  stored_origin text;
  previous_stamp numeric;
  attempted numeric;
  origin_value text := 'native-glance:' || p_version;
  changed boolean;
begin
  if p_user is null or p_widget is null or p_version is null or p_version = ''
    or p_source_updated_at is null or not (p_source_updated_at > 0 and p_source_updated_at <= extract(epoch from clock_timestamp()) * 1000)
    or p_attempted_at is null or not (p_attempted_at > 0 and p_attempted_at < 1e16)
    or jsonb_typeof(p_glance) is distinct from 'object' or octet_length(p_glance::text) > 4096
    or p_glance->>'v' is distinct from '1' or jsonb_typeof(p_glance->'updatedAt') is distinct from 'number'
  then raise exception 'invalid native glance commit' using errcode = '22023'; end if;
  if (p_glance->>'updatedAt')::numeric is distinct from p_source_updated_at then
    raise exception 'native glance timestamp does not match source' using errcode = '22023';
  end if;
  select data into head from public.user_docs
    where user_id = p_user and collection = 'widget' and doc_id = p_widget and deleted = false
    for update;
  if not found or head->>'activeVersionId' is distinct from p_version then return 'unsupported'; end if;
  select data into metadata from public.user_docs
    where user_id = p_user and collection = 'native-glance-refresh' and doc_id = p_widget for update;
  previous_stamp := case when metadata->>'versionId' = p_version
    and jsonb_typeof(metadata->'sourceUpdatedAt') = 'number' then (metadata->>'sourceUpdatedAt')::numeric else 0 end;
  attempted := case when jsonb_typeof(metadata->'attemptedAt') = 'number'
    then (metadata->>'attemptedAt')::numeric else 0 end;
  -- Providers may reuse one timestamp for corrected values. A delayed request
  -- must not overwrite a newer attempt merely because their source clocks tie.
  if previous_stamp > p_source_updated_at or attempted > p_attempted_at then return 'stale'; end if;
  select data, origin into stored, stored_origin from public.user_docs
    where user_id = p_user and collection = 'glance' and doc_id = p_widget and deleted = false for update;
  changed := stored is distinct from p_glance or stored_origin is distinct from origin_value;
  if changed then
    insert into public.user_docs(user_id, collection, doc_id, data, deleted, origin)
      values(p_user, 'glance', p_widget, p_glance, false, origin_value)
      on conflict(user_id, collection, doc_id) do update
        set data = excluded.data, deleted = false, origin = excluded.origin;
  end if;
  insert into public.user_docs(user_id, collection, doc_id, data, deleted, origin)
    values(p_user, 'native-glance-refresh', p_widget,
      jsonb_build_object('attemptedAt', greatest(p_attempted_at, attempted), 'versionId', p_version, 'sourceUpdatedAt', p_source_updated_at),
      false, 'native-glance-refresh')
    on conflict(user_id, collection, doc_id) do update
      set data = excluded.data, deleted = false, origin = excluded.origin;
  return case when changed then 'updated' else 'unchanged' end;
end;
$$;

create or replace function public.native_glance_attempt(p_user uuid, p_widget text, p_version text, p_attempted_at numeric)
returns boolean language sql security invoker set search_path = '' as $$
  select private.native_glance_attempt(p_user, p_widget, p_version, p_attempted_at);
$$;
create or replace function public.native_glance_commit(p_user uuid, p_widget text, p_version text, p_glance jsonb, p_source_updated_at numeric, p_attempted_at numeric)
returns text language sql security invoker set search_path = '' as $$
  select private.native_glance_commit(p_user, p_widget, p_version, p_glance, p_source_updated_at, p_attempted_at);
$$;

revoke all on function private.native_glance_attempt(uuid,text,text,numeric), private.native_glance_commit(uuid,text,text,jsonb,numeric,numeric) from public, anon, authenticated;
revoke all on function public.native_glance_attempt(uuid,text,text,numeric), public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.native_glance_attempt(uuid,text,text,numeric), private.native_glance_commit(uuid,text,text,jsonb,numeric,numeric) to service_role;
grant execute on function public.native_glance_attempt(uuid,text,text,numeric), public.native_glance_commit(uuid,text,text,jsonb,numeric,numeric) to service_role;
