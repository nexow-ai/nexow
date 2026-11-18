-- Run against a disposable database with 20261117190000_patch_user_doc.sql applied.
-- patch_user_doc merges field-level changes into a widget head instead of replacing it, so a
-- device with a stale copy can only change what it actually changed. Rolls back.
begin;

do $$
declare
  me    uuid := '00000000-0000-0000-0000-0000000000a1';
  other uuid := '00000000-0000-0000-0000-0000000000a2';
  doc   jsonb;
  before_at timestamptz;
begin
  perform set_config('request.jwt.claim.sub', me::text, true);
  set local role authenticated;

  -- The newer head another device wrote.
  insert into public.user_docs(user_id, collection, doc_id, data, deleted)
  values (me, 'widget', 'w1', '{"widgetId":"w1","activeVersionId":"v2","meta":{"title":"Newer"},"lineage":{"id":"L"}}', false);
  before_at := (select updated_at from public.user_docs where doc_id = 'w1');

  -- 1. A stale device patches ONLY its draft: pointer, meta and lineage must survive.
  perform public.patch_user_doc('widget', 'w1', '{"draft":"typing..."}', '{}', 'dev-b');
  select data into doc from public.user_docs where doc_id = 'w1';
  if doc->>'draft' <> 'typing...' or doc->>'activeVersionId' <> 'v2' or doc#>>'{meta,title}' <> 'Newer' or doc#>>'{lineage,id}' <> 'L' then
    raise exception 'patch clobbered untouched fields: %', doc;
  end if;
  if (select updated_at from public.user_docs where doc_id = 'w1') <= before_at then
    raise exception 'updated_at was not bumped, so other devices would never pull the patch';
  end if;
  if (select origin from public.user_docs where doc_id = 'w1') <> 'dev-b' then raise exception 'origin not recorded'; end if;

  -- 2. unset removes only the named key.
  perform public.patch_user_doc('widget', 'w1', '{}', array['draft'], 'dev-b');
  select data into doc from public.user_docs where doc_id = 'w1';
  if doc ? 'draft' or doc->>'activeVersionId' <> 'v2' then raise exception 'unset removed the wrong thing: %', doc; end if;

  -- 3. A patch to a missing row creates nothing...
  perform public.patch_user_doc('widget', 'ghost', '{"draft":"x"}');
  if exists (select 1 from public.user_docs where doc_id = 'ghost') then raise exception 'a patch created a stub row'; end if;

  -- 4. ...unless a create payload is given, and then the patch is applied on top of it.
  perform public.patch_user_doc('widget', 'fresh', '{"draft":"hi"}', '{}', null, '{"widgetId":"fresh","versions":[],"activeVersionId":null}');
  select data into doc from public.user_docs where doc_id = 'fresh';
  if doc->>'draft' <> 'hi' or doc->>'widgetId' <> 'fresh' then raise exception 'create payload not honoured: %', doc; end if;
  -- ...and a create payload never resets an existing row's pointer.
  perform public.patch_user_doc('widget', 'w1', '{"draft":"again"}', '{}', null, '{"widgetId":"w1","versions":[],"activeVersionId":null}');
  select data into doc from public.user_docs where doc_id = 'w1';
  if doc->>'activeVersionId' <> 'v2' then raise exception 'create payload reset the active pointer: %', doc; end if;

  -- 5. A tombstone is never resurrected by a stale patch, with or without a create payload.
  reset role;
  perform set_config('request.jwt.claim.sub', me::text, true);
  update public.user_docs set data = null, deleted = true where doc_id = 'w1';
  set local role authenticated;
  perform public.patch_user_doc('widget', 'w1', '{"draft":"zombie"}');
  perform public.patch_user_doc('widget', 'w1', '{"draft":"zombie"}', '{}', null, '{"widgetId":"w1"}');
  if not (select deleted from public.user_docs where doc_id = 'w1') then raise exception 'a stale patch resurrected a deleted widget'; end if;

  -- 6. RLS: it cannot reach another account's row.
  reset role;
  insert into public.user_docs(user_id, collection, doc_id, data, deleted) values (other, 'widget', 'theirs', '{"draft":"mine"}', false);
  perform set_config('request.jwt.claim.sub', me::text, true);
  set local role authenticated;
  perform public.patch_user_doc('widget', 'theirs', '{"draft":"hacked"}');
  reset role;
  if (select data->>'draft' from public.user_docs where doc_id = 'theirs') <> 'mine' then raise exception 'patched another account''s row'; end if;

  -- 7. Only heads, only objects, only when signed in.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', me::text, true);
  begin perform public.patch_user_doc('state', 'w1', '{}'); raise exception 'patched a non-widget collection';
  exception when sqlstate '22023' then null; end;
  begin perform public.patch_user_doc('widget', 'w1', '[1]'); raise exception 'accepted a non-object patch';
  exception when sqlstate '22023' then null; end;
  perform set_config('request.jwt.claim.sub', '', true);
  begin perform public.patch_user_doc('widget', 'w1', '{}'); raise exception 'patched while signed out';
  exception when sqlstate '28000' then null; end;
  reset role;
  if has_function_privilege('anon', 'public.patch_user_doc(text,text,jsonb,text[],text,jsonb)', 'EXECUTE') then
    raise exception 'anon can execute patch_user_doc';
  end if;
end $$;

rollback;
