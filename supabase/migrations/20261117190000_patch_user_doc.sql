-- Field-level merge for widget heads.
--
-- WHY. Every writer of a widget's head doc (composer draft, title/meta, icon, venues,
-- data calls, app state, the active-version pointer...) used to re-upload the WHOLE head
-- built from the device's cached copy, as a blind upsert. A device whose copy was stale
-- (it was offline, backgrounded, or had not yet pulled another device's newer row) wrote
-- the OLD active-version pointer, title, lineage and icon back over the newer ones:
-- "my edits did not sync", "the widget came up empty", "it reverted". Per-doc
-- last-write-wins is the right merge for a whole doc and the wrong one for a head, which
-- several devices touch field by field.
--
-- This merges only the keys the caller names into the row that is there NOW, server side,
-- in one statement, so a stale device can only ever change what it actually changed.
--
--   p_set     keys to set (each value is that field's complete new value)
--   p_unset   keys to remove
--   p_create  what to insert if the row does not exist. NULL = never create: a stale edit
--             must not bring a deleted widget back as a stub, and a tombstoned row is left
--             alone either way (deletes win).
--
-- security invoker: the caller's RLS applies exactly as for a plain upsert (own rows
-- only); the function adds no privilege.

create or replace function public.patch_user_doc(
  p_collection text,
  p_doc_id     text,
  p_set        jsonb,
  p_unset      text[] default '{}',
  p_origin     text default null,
  p_create     jsonb default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_set   jsonb := coalesce(p_set, '{}'::jsonb);
  v_unset text[] := coalesce(p_unset, '{}'::text[]);
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  -- Only heads are patched: other collections are whole docs with their own semantics.
  if p_collection is distinct from 'widget' then
    raise exception 'patch_user_doc only patches widget heads' using errcode = '22023';
  end if;
  if jsonb_typeof(v_set) is distinct from 'object'
     or (p_create is not null and jsonb_typeof(p_create) is distinct from 'object') then
    raise exception 'patch_user_doc needs JSON objects' using errcode = '22023';
  end if;

  if p_create is null then
    update public.user_docs
       set data   = (data - v_unset) || v_set,
           origin = coalesce(p_origin, origin)
     where user_id = v_uid
       and collection = p_collection
       and doc_id = p_doc_id
       and not deleted;
  else
    insert into public.user_docs as d (user_id, collection, doc_id, data, deleted, origin)
    values (v_uid, p_collection, p_doc_id, (p_create - v_unset) || v_set, false, p_origin)
    on conflict (user_id, collection, doc_id) do update
      set data   = (d.data - v_unset) || v_set,
          origin = coalesce(p_origin, d.origin)
      where not d.deleted;
  end if;
end;
$$;

revoke all on function public.patch_user_doc(text, text, jsonb, text[], text, jsonb) from public, anon;
grant execute on function public.patch_user_doc(text, text, jsonb, text[], text, jsonb) to authenticated, service_role;
