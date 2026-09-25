-- Edit and delete private messages (1:1 and group threads), the way people
-- already expect from WhatsApp, iMessage and Telegram.
--
-- WHAT THIS ADDS.
--
--   * EDIT. The author changes a message's text for 15 minutes after sending
--     it. `edited_at` is set, and both sides show "edited". Attachments are
--     never edited: a photo is taken back by deleting the message.
--
--   * DELETE FOR EVERYONE. The author takes a message back for 48 hours. The
--     row stays, so the thread keeps its shape and the other side sees "This
--     message was deleted": body emptied, attachments cleared, reactions
--     removed, `deleted_at` set. The RPC answers with the storage paths the
--     message held; the client removes them from the `dm-media` bucket (a
--     sender may delete in their own folder, 0154). Deleting storage objects
--     from SQL is not something Supabase allows, and once the row no longer
--     names a path, nothing points at the file any more.
--
--   * DELETE FOR ME. Either side hides a message from their own view, at any
--     time. The row is untouched for the other side; a `dm_message_hides` row
--     makes the read policies skip it for this one person. The other side is
--     never told.
--
--   * The thread and group previews follow: editing or deleting the latest
--     message rewrites the line the inbox shows.
--
-- Everything goes through security-definer RPCs, which check the author, the
-- window and the thread. Realtime needs nothing new: dm_messages and
-- dm_group_messages are already published, and an edit or a delete is an
-- UPDATE that each client applies.
--
-- ALSO CLOSED HERE. The recipient's UPDATE policy on dm_messages (0025) exists
-- so a reader can set `read_at`, but the table-wide UPDATE grant let that same
-- reader rewrite the body of a message they received. The grant is narrowed
-- to `read_at`; edits by the author go through edit_direct_message.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
alter table public.dm_messages
  add column if not exists edited_at timestamptz,
  add column if not exists deleted_at timestamptz;
alter table public.dm_group_messages
  add column if not exists edited_at timestamptz,
  add column if not exists deleted_at timestamptz;

-- A deleted message is the one row allowed to carry nothing.
alter table public.dm_messages drop constraint if exists dm_messages_body_len;
alter table public.dm_messages add constraint dm_messages_body_len check (
  char_length(body) <= 4000
  and jsonb_typeof(attachments) = 'array'
  and jsonb_array_length(attachments) <= 8
  and (
    char_length(body) >= 1
    or jsonb_array_length(attachments) >= 1
    or deleted_at is not null
  )
);

alter table public.dm_group_messages drop constraint if exists dm_group_messages_body_len;
alter table public.dm_group_messages add constraint dm_group_messages_body_len check (
  char_length(body) <= 4000
  and jsonb_typeof(attachments) = 'array'
  and jsonb_array_length(attachments) <= 8
  and (
    char_length(body) >= 1
    or jsonb_array_length(attachments) >= 1
    or deleted_at is not null
  )
);

-- The reader updates read_at, and nothing else.
revoke update on table public.dm_messages from authenticated;
grant update (read_at) on table public.dm_messages to authenticated;

-- ---------------------------------------------------------------------------
-- Delete for me
-- ---------------------------------------------------------------------------
create table if not exists public.dm_message_hides (
  profile_id       uuid not null references public.profiles(id) on delete cascade,
  message_id       uuid references public.dm_messages(id) on delete cascade,
  group_message_id uuid references public.dm_group_messages(id) on delete cascade,
  hidden_at        timestamptz not null default now(),

  constraint dm_message_hides_one_target check (num_nonnulls(message_id, group_message_id) = 1)
);

create unique index if not exists dm_message_hides_direct_idx
  on public.dm_message_hides (profile_id, message_id) where message_id is not null;
create unique index if not exists dm_message_hides_group_idx
  on public.dm_message_hides (profile_id, group_message_id) where group_message_id is not null;

alter table public.dm_message_hides enable row level security;

drop policy if exists "People read their own hides" on public.dm_message_hides;
create policy "People read their own hides"
  on public.dm_message_hides for select
  using ((select auth.uid()) = profile_id);

-- Written only through delete_direct_message / delete_dm_group_message.
grant select on table public.dm_message_hides to authenticated;

drop policy if exists "Second factor required" on public.dm_message_hides;
create policy "Second factor required" on public.dm_message_hides
  as restrictive
  to authenticated
  using (public.session_meets_mfa())
  with check (public.session_meets_mfa());

-- The read policies, as before, minus what the reader hid.
drop policy if exists "Participants read their messages" on public.dm_messages;
create policy "Participants read their messages"
  on public.dm_messages for select
  using (
    (select auth.uid()) in (sender_id, recipient_id)
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = sender_id and b.blocked_id = recipient_id)
         or (b.blocker_id = recipient_id and b.blocked_id = sender_id)
    )
    and not exists (
      select 1 from public.dm_message_hides h
      where h.message_id = dm_messages.id
        and h.profile_id = (select auth.uid())
    )
  );

drop policy if exists "Members read group messages" on public.dm_group_messages;
create policy "Members read group messages"
  on public.dm_group_messages for select
  using (
    private.is_dm_group_member(group_id, (select auth.uid()))
    and not exists (
      select 1 from public.dm_message_hides h
      where h.group_message_id = dm_group_messages.id
        and h.profile_id = (select auth.uid())
    )
  );

-- Nobody reacts to a message that was taken back.
drop policy if exists "Users add their own reactions" on public.dm_message_reactions;
create policy "Users add their own reactions"
  on public.dm_message_reactions for insert
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.dm_messages m
      where m.id = message_id
        and m.deleted_at is null
        and (select auth.uid()) in (m.sender_id, m.recipient_id)
    )
  );

-- ---------------------------------------------------------------------------
-- The windows, in one place.
-- ---------------------------------------------------------------------------
create or replace function private.dm_edit_window()
returns interval language sql immutable set search_path = '' as $$ select interval '15 minutes' $$;

create or replace function private.dm_unsend_window()
returns interval language sql immutable set search_path = '' as $$ select interval '48 hours' $$;

-- The inbox line for a message that was taken back.
create or replace function private.dm_deleted_preview()
returns text language sql immutable set search_path = '' as $$ select 'Message deleted' $$;

-- The paths a message's attachments name.
create or replace function private.dm_attachment_paths(p_attachments jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(a->>'path') filter (where a->>'path' is not null), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_attachments, '[]'::jsonb)) a
$$;

-- ---------------------------------------------------------------------------
-- 1:1
-- ---------------------------------------------------------------------------

-- Rewrites the conversation's inbox line when [p_message] is its latest.
create or replace function private.dm_refresh_conversation_preview(p_conversation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last public.dm_messages;
begin
  select * into v_last
  from public.dm_messages
  where conversation_id = p_conversation
  order by created_at desc
  limit 1;
  if not found then
    return;
  end if;
  update public.dm_conversations
  set last_message_body = case
        when v_last.deleted_at is not null then private.dm_deleted_preview()
        else private.dm_preview(v_last.body, v_last.attachments)
      end
  where id = p_conversation;
end;
$$;

create or replace function public.edit_direct_message(p_message uuid, p_body text)
returns public.dm_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_body text := btrim(coalesce(p_body, ''));
  v_msg  public.dm_messages;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;

  select * into v_msg from public.dm_messages where id = p_message for update;
  if not found or v_msg.sender_id <> v_uid then
    raise exception 'not your message' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.profile_blocks b
    where (b.blocker_id = v_msg.sender_id and b.blocked_id = v_msg.recipient_id)
       or (b.blocker_id = v_msg.recipient_id and b.blocked_id = v_msg.sender_id)
  ) then
    raise exception 'not allowed to message this user' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null then
    raise exception 'message was deleted' using errcode = '22023';
  end if;
  if now() - v_msg.created_at > private.dm_edit_window() then
    raise exception 'edit window has passed' using errcode = '22023';
  end if;
  if char_length(v_body) > 4000
     or (v_body = '' and jsonb_array_length(v_msg.attachments) = 0) then
    raise exception 'message body must be 1-4000 characters' using errcode = '22023';
  end if;
  if v_body = v_msg.body then
    return v_msg;
  end if;

  update public.dm_messages
  set body = v_body, edited_at = now()
  where id = p_message
  returning * into v_msg;

  perform private.dm_refresh_conversation_preview(v_msg.conversation_id);
  return v_msg;
end;
$$;

-- Answers { hidden } for "delete for me", { deleted, paths } for "delete for
-- everyone" — the storage paths the caller should now remove.
create or replace function public.delete_direct_message(
  p_message uuid,
  p_for_everyone boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_msg   public.dm_messages;
  v_paths jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;

  select * into v_msg from public.dm_messages where id = p_message for update;
  if not found or v_uid not in (v_msg.sender_id, v_msg.recipient_id) then
    raise exception 'not your message' using errcode = '42501';
  end if;

  if not coalesce(p_for_everyone, false) then
    insert into public.dm_message_hides (profile_id, message_id)
    values (v_uid, p_message)
    on conflict do nothing;
    return jsonb_build_object('hidden', true, 'paths', '[]'::jsonb);
  end if;

  if v_msg.sender_id <> v_uid then
    raise exception 'not your message' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null then
    return jsonb_build_object('deleted', true, 'paths', '[]'::jsonb);
  end if;
  if now() - v_msg.created_at > private.dm_unsend_window() then
    raise exception 'delete window has passed' using errcode = '22023';
  end if;

  v_paths := private.dm_attachment_paths(v_msg.attachments);

  update public.dm_messages
  set body = '', attachments = '[]'::jsonb, deleted_at = now(), edited_at = null
  where id = p_message;

  delete from public.dm_message_reactions where message_id = p_message;

  perform private.dm_refresh_conversation_preview(v_msg.conversation_id);
  return jsonb_build_object('deleted', true, 'paths', v_paths);
end;
$$;

revoke all on function private.dm_refresh_conversation_preview(uuid) from public;
revoke all on function public.edit_direct_message(uuid, text) from public;
revoke all on function public.delete_direct_message(uuid, boolean) from public;
grant execute on function public.edit_direct_message(uuid, text) to authenticated;
grant execute on function public.delete_direct_message(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Groups
-- ---------------------------------------------------------------------------
create or replace function private.dm_refresh_group_preview(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last public.dm_group_messages;
begin
  select * into v_last
  from public.dm_group_messages
  where group_id = p_group
  order by created_at desc
  limit 1;
  if not found then
    return;
  end if;
  update public.dm_groups
  set last_message_preview = left(case
        when v_last.deleted_at is not null then private.dm_deleted_preview()
        else private.dm_preview(v_last.body, v_last.attachments)
      end, 140)
  where id = p_group;
end;
$$;

create or replace function public.edit_dm_group_message(p_message uuid, p_body text)
returns public.dm_group_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_body text := btrim(coalesce(p_body, ''));
  v_msg  public.dm_group_messages;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;

  select * into v_msg from public.dm_group_messages where id = p_message for update;
  if not found or v_msg.sender_id <> v_uid then
    raise exception 'not your message' using errcode = '42501';
  end if;
  if not private.is_dm_group_member(v_msg.group_id, v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null then
    raise exception 'message was deleted' using errcode = '22023';
  end if;
  if now() - v_msg.created_at > private.dm_edit_window() then
    raise exception 'edit window has passed' using errcode = '22023';
  end if;
  if char_length(v_body) > 4000
     or (v_body = '' and jsonb_array_length(v_msg.attachments) = 0) then
    raise exception 'message body must be 1-4000 characters' using errcode = '22023';
  end if;
  if v_body = v_msg.body then
    return v_msg;
  end if;

  update public.dm_group_messages
  set body = v_body, edited_at = now()
  where id = p_message
  returning * into v_msg;

  perform private.dm_refresh_group_preview(v_msg.group_id);
  return v_msg;
end;
$$;

create or replace function public.delete_dm_group_message(
  p_message uuid,
  p_for_everyone boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_msg   public.dm_group_messages;
  v_paths jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;

  select * into v_msg from public.dm_group_messages where id = p_message for update;
  if not found or not private.is_dm_group_member(v_msg.group_id, v_uid) then
    raise exception 'not your message' using errcode = '42501';
  end if;

  if not coalesce(p_for_everyone, false) then
    insert into public.dm_message_hides (profile_id, group_message_id)
    values (v_uid, p_message)
    on conflict do nothing;
    return jsonb_build_object('hidden', true, 'paths', '[]'::jsonb);
  end if;

  if v_msg.sender_id <> v_uid then
    raise exception 'not your message' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null then
    return jsonb_build_object('deleted', true, 'paths', '[]'::jsonb);
  end if;
  if now() - v_msg.created_at > private.dm_unsend_window() then
    raise exception 'delete window has passed' using errcode = '22023';
  end if;

  v_paths := private.dm_attachment_paths(v_msg.attachments);

  update public.dm_group_messages
  set body = '', attachments = '[]'::jsonb, deleted_at = now(), edited_at = null
  where id = p_message;

  perform private.dm_refresh_group_preview(v_msg.group_id);
  return jsonb_build_object('deleted', true, 'paths', v_paths);
end;
$$;

revoke all on function private.dm_refresh_group_preview(uuid) from public;
revoke all on function public.edit_dm_group_message(uuid, text) from public;
revoke all on function public.delete_dm_group_message(uuid, boolean) from public;
grant execute on function public.edit_dm_group_message(uuid, text) to authenticated;
grant execute on function public.delete_dm_group_message(uuid, boolean) to authenticated;
