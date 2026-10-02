-- Private widget shares stop carrying the sender's prompt.
--
-- 0156 snapshotted the sender's active version INCLUDING its prompt, and the
-- row is readable by both parties, so the recipient could read the sender's
-- prompt — through /ws/<id>, the mobile share screen, or simply by selecting
-- the column with their own session. accept_widget_share then copied that
-- prompt into the recipient's own widget-version, where the app's "built
-- from" history showed it again.
--
-- A prompt is the sender's private intent, not something a widget needs to
-- run (only the code runs). It is the same line the marketplace draws in
-- 0061: "prompts and private build history never leave the author". So:
--
--   * the invariant lives in the DATA, not in a read-side filter: existing
--     rows lose their prompt, a check constraint keeps the column empty, and
--     share_widget_direct no longer writes it (nor falls back to it for the
--     title — a title-less widget is sent as "Widget");
--   * accept_widget_share files the copy with an empty prompt;
--   * the column itself STAYS, always null, so a client built against 0156
--     that still selects it keeps working. Revoking it instead would answer
--     those clients with 42501 and break the page.
--
-- The sender loses nothing: the prompt is still in their own widget's history.
-- The code stays readable by the recipient on purpose — it is what runs on
-- their device, and they should be able to read it before adding it.
--
-- Copies a recipient accepted BEFORE this migration keep the prompt they
-- received; this does not rewrite rows in anyone's user_docs.

update public.widget_direct_shares set prompt = null where prompt is not null;

alter table public.widget_direct_shares
  drop constraint if exists widget_direct_shares_no_prompt;
alter table public.widget_direct_shares
  add constraint widget_direct_shares_no_prompt check (prompt is null);

comment on column public.widget_direct_shares.prompt is
  'Always null since 0158: a share never carries the sender''s prompt. Kept so clients built against 0156 can still select it.';

-- ---------------------------------------------------------------------------
-- Send: as 0156, without the prompt
-- ---------------------------------------------------------------------------
create or replace function public.share_widget_direct(
  p_recipient uuid,
  p_widget_id text,
  p_title     text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_head    jsonb;
  v_version jsonb;
  v_title   text := left(btrim(coalesce(p_title, '')), 120);
  v_id      uuid;
begin
  if v_uid is null then
    raise exception 'sign in to share a widget' using errcode = '42501';
  end if;
  if p_widget_id is null or p_widget_id = '' then
    raise exception 'no widget to share' using errcode = '22023';
  end if;
  if not public.can_dm(v_uid, p_recipient) then
    raise exception 'you can only send a widget to someone who follows you'
      using errcode = '42501';
  end if;

  if (
    select count(*) from public.widget_direct_shares
    where sender_id = v_uid and created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'too many widgets sent — try again later' using errcode = '54000';
  end if;

  select d.data into v_head
  from public.user_docs d
  where d.user_id = v_uid
    and d.collection = 'widget'
    and d.doc_id = p_widget_id
    and not d.deleted;
  if v_head is null then
    raise exception 'widget not found' using errcode = 'P0002';
  end if;

  select d.data -> 'version' into v_version
  from public.user_docs d
  where d.user_id = v_uid
    and d.collection = 'widget-version'
    and d.doc_id = p_widget_id || ':' || coalesce(v_head ->> 'activeVersionId', '')
    and not d.deleted;
  if v_version is null or coalesce(btrim(v_version ->> 'code'), '') = '' then
    raise exception 'this widget has no built version to send' using errcode = '22023';
  end if;

  -- Never the prompt: an untitled widget would otherwise hand it over as its
  -- title.
  if v_title = '' then
    v_title := left(coalesce(
      nullif(btrim(v_head -> 'meta' ->> 'title'), ''),
      'Widget'
    ), 120);
  end if;

  insert into public.widget_direct_shares (
    sender_id, recipient_id, source_widget_id, title, prompt, code, files
  ) values (
    v_uid,
    p_recipient,
    p_widget_id,
    v_title,
    null,
    v_version ->> 'code',
    case when jsonb_typeof(v_version -> 'files') = 'array'
      then v_version -> 'files' else '[]'::jsonb end
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Accept: as 0156, the copy carries an empty prompt
-- ---------------------------------------------------------------------------
create or replace function public.accept_widget_share(p_share_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_share   public.widget_direct_shares;
  v_widget  text;
  v_version text;
  v_now     bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if v_uid is null then
    raise exception 'sign in to add this widget' using errcode = '42501';
  end if;

  select * into v_share
  from public.widget_direct_shares
  where id = p_share_id and recipient_id = v_uid
  for update;
  if not found then
    raise exception 'this share is not for you, or it was taken back'
      using errcode = 'P0002';
  end if;

  if v_share.accepted_widget_id is not null and exists (
    select 1 from public.user_docs d
    where d.user_id = v_uid
      and d.collection = 'widget'
      and d.doc_id = v_share.accepted_widget_id
      and not d.deleted
  ) then
    return v_share.accepted_widget_id;
  end if;

  v_widget := gen_random_uuid()::text;
  v_version := gen_random_uuid()::text;

  insert into public.user_docs (user_id, collection, doc_id, data, deleted, origin)
  values (
    v_uid,
    'widget-version',
    v_widget || ':' || v_version,
    jsonb_build_object(
      'widgetId', v_widget,
      'version', jsonb_strip_nulls(jsonb_build_object(
        'id', v_version,
        -- A string, as WidgetVersion.prompt is typed, but empty: the
        -- sender's prompt never reaches the recipient's history.
        'prompt', '',
        'code', v_share.code,
        'files', case when jsonb_array_length(v_share.files) > 0 then v_share.files end,
        'createdAt', v_now,
        'provenance', jsonb_build_object(
          'origin', 'shared',
          'authorId', v_share.sender_id
        )
      ))
    ),
    false,
    'share'
  );

  insert into public.user_docs (user_id, collection, doc_id, data, deleted, origin)
  values (
    v_uid,
    'widget',
    v_widget,
    jsonb_build_object(
      'widgetId', v_widget,
      'versions', '[]'::jsonb,
      'activeVersionId', v_version,
      'meta', jsonb_build_object('title', v_share.title),
      'origin', jsonb_build_object(
        'kind', 'widget',
        'sharedFrom', jsonb_build_object(
          'userId', v_share.sender_id,
          'widgetId', v_share.source_widget_id,
          'shareId', v_share.id
        )
      )
    ),
    false,
    'share'
  );

  update public.widget_direct_shares
  set accepted_at = now(), accepted_widget_id = v_widget
  where id = v_share.id;

  return v_widget;
end;
$$;

revoke all on function public.share_widget_direct(uuid, text, text) from public, anon;
revoke all on function public.accept_widget_share(uuid) from public, anon;
grant execute on function public.share_widget_direct(uuid, text, text) to authenticated;
grant execute on function public.accept_widget_share(uuid) to authenticated;
