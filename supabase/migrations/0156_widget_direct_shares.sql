-- Private widget shares: send one widget to one person, without a post.
--
-- Until now the only way a widget left an account was publicly: a community
-- post (profile_posts, whose visibilities are public / followers / friends /
-- private — none of them "this one person") or a marketplace listing. The
-- mobile app's "Send to a friend" therefore published a public post first and
-- messaged its link, which is not what "send it to a friend" means.
--
-- A share is a row here, readable by its two parties only:
--
--   * share_widget_direct(recipient, widget, title) — security definer. The
--     caller must own the widget (its head in user_docs, live) and be allowed
--     to message the recipient (can_dm: the recipient follows the sender, no
--     block either way — the same rule as a DM). The snapshot is taken HERE,
--     from the sender's stored active version, so what arrives is what the
--     sender's account actually runs.
--   * accept_widget_share(share) — security definer. The recipient files a
--     copy in their own user_docs (a head and one version, the shapes of
--     app/sync/docTypes.ts), named after the share and stamped with where it
--     came from. Nothing lands in anyone's widgets until they accept.
--
-- The link to the share travels as an ordinary DM (`/ws/<id>`), so messaging
-- needs no new attachment kind and its RLS is untouched.

create table if not exists public.widget_direct_shares (
  id                 uuid primary key default gen_random_uuid(),
  sender_id          uuid not null references public.profiles(id) on delete cascade,
  recipient_id       uuid not null references public.profiles(id) on delete cascade,
  source_widget_id   text not null,
  title              text not null,
  prompt             text,
  code               text not null,
  files              jsonb not null default '[]'::jsonb,
  created_at         timestamptz not null default now(),
  accepted_at        timestamptz,
  accepted_widget_id text,

  constraint widget_direct_shares_parties check (sender_id <> recipient_id),
  constraint widget_direct_shares_title_len check (char_length(title) between 1 and 120),
  constraint widget_direct_shares_prompt_len check (prompt is null or char_length(prompt) <= 20000),
  constraint widget_direct_shares_code_len check (char_length(code) between 1 and 400000),
  constraint widget_direct_shares_files check (
    jsonb_typeof(files) = 'array' and char_length(files::text) <= 1000000
  )
);

create index if not exists widget_direct_shares_recipient_idx
  on public.widget_direct_shares (recipient_id, created_at desc);
create index if not exists widget_direct_shares_sender_idx
  on public.widget_direct_shares (sender_id, created_at desc);

alter table public.widget_direct_shares enable row level security;

-- Reads: the two parties, and nobody else.
drop policy if exists "Parties read their widget shares" on public.widget_direct_shares;
create policy "Parties read their widget shares"
  on public.widget_direct_shares for select
  using ((select auth.uid()) in (sender_id, recipient_id));

-- Either party may take a share back (unsend / dismiss). Writes go through the
-- RPCs below; there is no insert or update policy.
drop policy if exists "Parties delete their widget shares" on public.widget_direct_shares;
create policy "Parties delete their widget shares"
  on public.widget_direct_shares for delete
  using ((select auth.uid()) in (sender_id, recipient_id));

-- Explicit grants (the 0017 lesson: a missing grant is an opaque 42501).
grant select, delete on table public.widget_direct_shares to authenticated;
grant select, insert, update, delete on table public.widget_direct_shares to service_role;

-- ---------------------------------------------------------------------------
-- Send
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

  -- A burst guard, not a quota: a person does not hand out sixty widgets an
  -- hour, a script does.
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

  if v_title = '' then
    v_title := left(coalesce(
      nullif(btrim(v_head -> 'meta' ->> 'title'), ''),
      nullif(btrim(v_version ->> 'prompt'), ''),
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
    left(v_version ->> 'prompt', 20000),
    v_version ->> 'code',
    case when jsonb_typeof(v_version -> 'files') = 'array'
      then v_version -> 'files' else '[]'::jsonb end
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Accept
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

  -- Accepting twice opens the copy already made, while it is still there.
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
        'prompt', v_share.prompt,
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
