-- Photos and videos in private messages (1:1 and group threads).
--
-- Until now a direct or group message was a text body, and a picture could
-- only travel as a URL inside it — which meant a PUBLIC URL: the chat rooms'
-- uploads go to the public profile-posts bucket (useChatMediaUpload.ts), fine
-- for a public room, wrong for a conversation between two people.
--
-- WHAT THIS ADDS.
--
--   * A PRIVATE bucket, `dm-media`. Nothing in it has a public URL; a reader
--     gets a short-lived signed URL, and storage RLS only signs for the people
--     in the thread. Paths name the thread:
--
--         dm/<least uid>_<greatest uid>/<sender uid>/<file>   a 1:1 pair
--         g/<group id>/<sender uid>/<file>                     a group
--
--     A pair, not a conversation id: the first message of a thread may be a
--     photo, uploaded before send_direct_message_media creates the
--     conversation.
--
--   * `attachments jsonb` on dm_messages and dm_group_messages: an array of
--     { path, kind: 'image' | 'video', mime, size, width?, height?,
--       duration? }. The body may now be empty when attachments are present.
--
--   * send_direct_message_media / send_dm_group_message_media: the text send
--     RPCs plus attachments, each checked here — the path belongs to this
--     thread AND this sender, the object exists in the bucket and was
--     uploaded by the caller, kind/mime/size within the chat's limits. The
--     conversation and group previews say "Photo" / "Video" when there is no
--     text. The existing text RPCs are untouched.
--
-- LIMITS, from the chat rooms' own (useChatMediaUpload.ts): images 8 MB,
-- videos 30 MB (60 s, which only a client can measure), at most 8 per
-- message. The bucket enforces 30 MB and the MIME list itself.
--
-- Everything here also requires the second factor where the account has one
-- (session_meets_mfa, 0101), like the message tables it serves.

-- ---------------------------------------------------------------------------
-- Bucket
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'dm-media',
  'dm-media',
  false,
  31457280,
  array[
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'video/mp4', 'video/quicktime', 'video/webm'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Who may touch an object: the thread's people, and for writes only in their
-- own folder. Parses the path defensively — a malformed name is "no", never
-- an error in the middle of a storage request.
-- ---------------------------------------------------------------------------
create schema if not exists private;

create or replace function private.dm_media_allowed(
  p_name text,
  p_uid uuid,
  p_write boolean
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
  v_pair  text[];
  v_a     uuid;
  v_b     uuid;
  v_group uuid;
  v_owner uuid;
begin
  if p_uid is null or array_length(v_parts, 1) <> 4 or v_parts[4] = '' then
    return false;
  end if;

  begin
    v_owner := v_parts[3]::uuid;
  exception when others then
    return false;
  end;
  if p_write and v_owner <> p_uid then
    return false;
  end if;

  if v_parts[1] = 'dm' then
    v_pair := string_to_array(v_parts[2], '_');
    if array_length(v_pair, 1) <> 2 then
      return false;
    end if;
    begin
      v_a := v_pair[1]::uuid;
      v_b := v_pair[2]::uuid;
    exception when others then
      return false;
    end;
    -- The canonical order, so one pair has one folder.
    if v_a >= v_b or p_uid not in (v_a, v_b) or v_owner not in (v_a, v_b) then
      return false;
    end if;
    -- Blocked either way: neither side reads or writes the thread's media,
    -- as with the messages themselves.
    if exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = v_a and b.blocked_id = v_b)
         or (b.blocker_id = v_b and b.blocked_id = v_a)
    ) then
      return false;
    end if;
    if p_write then
      return public.can_dm(p_uid, case when p_uid = v_a then v_b else v_a end);
    end if;
    return true;
  elsif v_parts[1] = 'g' then
    begin
      v_group := v_parts[2]::uuid;
    exception when others then
      return false;
    end;
    return private.is_dm_group_member(v_group, p_uid);
  end if;

  return false;
end;
$$;

-- Left executable by everyone, like private.is_dm_group_member: storage RLS
-- calls it as the requesting user. It answers yes/no and reveals nothing else.

drop policy if exists "Thread members read dm media" on storage.objects;
create policy "Thread members read dm media"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'dm-media'
    and public.session_meets_mfa()
    and private.dm_media_allowed(name, (select auth.uid()), false)
  );

drop policy if exists "Senders upload dm media" on storage.objects;
create policy "Senders upload dm media"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'dm-media'
    and public.session_meets_mfa()
    and private.dm_media_allowed(name, (select auth.uid()), true)
  );

-- A sender may take back an upload (a send that failed after the upload).
drop policy if exists "Senders delete their dm media" on storage.objects;
create policy "Senders delete their dm media"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'dm-media'
    and (storage.foldername(name))[3] = (select auth.uid())::text
  );

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
alter table public.dm_messages
  add column if not exists attachments jsonb not null default '[]'::jsonb;
alter table public.dm_group_messages
  add column if not exists attachments jsonb not null default '[]'::jsonb;

alter table public.dm_messages drop constraint if exists dm_messages_body_len;
alter table public.dm_messages add constraint dm_messages_body_len check (
  char_length(body) <= 4000
  and jsonb_typeof(attachments) = 'array'
  and jsonb_array_length(attachments) <= 8
  and (char_length(body) >= 1 or jsonb_array_length(attachments) >= 1)
);

alter table public.dm_group_messages drop constraint if exists dm_group_messages_body_len;
alter table public.dm_group_messages add constraint dm_group_messages_body_len check (
  char_length(body) <= 4000
  and jsonb_typeof(attachments) = 'array'
  and jsonb_array_length(attachments) <= 8
  and (char_length(body) >= 1 or jsonb_array_length(attachments) >= 1)
);

-- Direct inserts (the RLS path beside the RPC) stay text-only: attachments
-- are only accepted through the RPCs below, which check each one.
drop policy if exists "Senders insert allowed messages" on public.dm_messages;
create policy "Senders insert allowed messages"
  on public.dm_messages for insert
  with check (
    (select auth.uid()) = sender_id
    and attachments = '[]'::jsonb
    and public.can_dm(sender_id, recipient_id)
    and exists (
      select 1 from public.dm_conversations c
      where c.id = conversation_id
        and c.profile_a = least(sender_id, recipient_id)
        and c.profile_b = greatest(sender_id, recipient_id)
    )
  );

-- ---------------------------------------------------------------------------
-- Validation shared by both send RPCs. Returns the attachments normalised to
-- the stored shape, or raises.
-- ---------------------------------------------------------------------------
create or replace function private.dm_checked_attachments(
  p_attachments jsonb,
  p_folder text,
  p_sender uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_item  jsonb;
  v_path  text;
  v_kind  text;
  v_mime  text;
  v_size  bigint;
  v_out   jsonb := '[]'::jsonb;
  v_width numeric;
  v_height numeric;
  v_duration numeric;
begin
  if p_attachments is null or p_attachments = 'null'::jsonb then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'attachments must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_attachments) > 8 then
    raise exception 'too many attachments' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_attachments) loop
    v_path := v_item->>'path';
    v_kind := v_item->>'kind';
    v_mime := v_item->>'mime';

    if v_path is null
       or v_path not like p_folder || '/' || p_sender::text || '/%'
       or v_path like '%/../%' then
      raise exception 'attachment is not in this thread' using errcode = '42501';
    end if;

    -- The file is really there, and the caller put it there.
    select coalesce((o.metadata->>'size')::bigint, 0) into v_size
    from storage.objects o
    where o.bucket_id = 'dm-media' and o.name = v_path
      and (o.owner_id = p_sender::text or o.owner = p_sender);
    if not found then
      raise exception 'attachment was not uploaded' using errcode = '22023';
    end if;

    if v_kind = 'image' then
      if v_mime not in ('image/jpeg', 'image/png', 'image/gif', 'image/webp') then
        raise exception 'unsupported image type' using errcode = '22023';
      end if;
      if v_size > 8388608 then
        raise exception 'image too large' using errcode = '22023';
      end if;
    elsif v_kind = 'video' then
      if v_mime not in ('video/mp4', 'video/quicktime', 'video/webm') then
        raise exception 'unsupported video type' using errcode = '22023';
      end if;
      if v_size > 31457280 then
        raise exception 'video too large' using errcode = '22023';
      end if;
    else
      raise exception 'attachment kind must be image or video' using errcode = '22023';
    end if;

    v_width := case when jsonb_typeof(v_item->'width') = 'number' then (v_item->>'width')::numeric end;
    v_height := case when jsonb_typeof(v_item->'height') = 'number' then (v_item->>'height')::numeric end;
    v_duration := case when jsonb_typeof(v_item->'duration') = 'number' then (v_item->>'duration')::numeric end;
    if v_kind = 'video' and v_duration is not null and v_duration > 61 then
      raise exception 'video too long' using errcode = '22023';
    end if;

    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'path', v_path,
      'kind', v_kind,
      'mime', v_mime,
      'size', v_size,
      'width', v_width,
      'height', v_height,
      'duration', v_duration
    )));
  end loop;

  return v_out;
end;
$$;

revoke all on function private.dm_checked_attachments(jsonb, text, uuid) from public;

-- The line a thread list shows for a message.
create or replace function private.dm_preview(p_body text, p_attachments jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when char_length(p_body) > 0 then p_body
    when jsonb_array_length(p_attachments) = 0 then p_body
    when not exists (
      select 1 from jsonb_array_elements(p_attachments) a where a->>'kind' <> 'image'
    ) then case when jsonb_array_length(p_attachments) = 1 then 'Photo'
                else jsonb_array_length(p_attachments) || ' photos' end
    when not exists (
      select 1 from jsonb_array_elements(p_attachments) a where a->>'kind' <> 'video'
    ) then case when jsonb_array_length(p_attachments) = 1 then 'Video'
                else jsonb_array_length(p_attachments) || ' videos' end
    else jsonb_array_length(p_attachments) || ' attachments'
  end
$$;

-- ---------------------------------------------------------------------------
-- 1:1: send_direct_message with attachments
-- ---------------------------------------------------------------------------
create or replace function public.send_direct_message_media(
  p_recipient uuid,
  p_body text,
  p_attachments jsonb
)
returns public.dm_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender uuid := (select auth.uid());
  v_body   text := btrim(coalesce(p_body, ''));
  v_a      uuid;
  v_b      uuid;
  v_conv   uuid;
  v_files  jsonb;
  v_msg    public.dm_messages;
begin
  if v_sender is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;
  if char_length(v_body) > 4000 then
    raise exception 'message body must be at most 4000 characters' using errcode = '22023';
  end if;
  if not public.can_dm(v_sender, p_recipient) then
    raise exception 'not allowed to message this user' using errcode = '42501';
  end if;

  v_a := least(v_sender, p_recipient);
  v_b := greatest(v_sender, p_recipient);
  v_files := private.dm_checked_attachments(
    p_attachments, 'dm/' || v_a::text || '_' || v_b::text, v_sender
  );
  if v_body = '' and jsonb_array_length(v_files) = 0 then
    raise exception 'message body must be 1-4000 characters' using errcode = '22023';
  end if;

  insert into public.dm_conversations (profile_a, profile_b)
  values (v_a, v_b)
  on conflict (profile_a, profile_b) do nothing;

  select id into v_conv
  from public.dm_conversations
  where profile_a = v_a and profile_b = v_b;

  insert into public.dm_messages (conversation_id, sender_id, recipient_id, body, attachments)
  values (v_conv, v_sender, p_recipient, v_body, v_files)
  returning * into v_msg;

  update public.dm_conversations
  set last_message_at        = v_msg.created_at,
      last_message_body      = private.dm_preview(v_msg.body, v_files),
      last_message_sender_id = v_sender
  where id = v_conv;

  return v_msg;
end;
$$;

revoke all on function public.send_direct_message_media(uuid, text, jsonb) from public;
grant execute on function public.send_direct_message_media(uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Groups: send_dm_group_message with attachments
-- ---------------------------------------------------------------------------
create or replace function public.send_dm_group_message_media(
  p_group uuid,
  p_body text,
  p_attachments jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender uuid := auth.uid();
  v_id     uuid;
  v_body   text := btrim(coalesce(p_body, ''));
  v_files  jsonb;
begin
  if v_sender is null then
    raise exception 'not_signed_in';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;
  if not private.is_dm_group_member(p_group, v_sender) then
    raise exception 'not_a_member';
  end if;
  if char_length(v_body) > 4000 then
    raise exception 'body_too_long';
  end if;

  v_files := private.dm_checked_attachments(p_attachments, 'g/' || p_group::text, v_sender);
  if v_body = '' and jsonb_array_length(v_files) = 0 then
    raise exception 'empty_body';
  end if;

  insert into public.dm_group_messages (group_id, sender_id, body, attachments)
  values (p_group, v_sender, v_body, v_files)
  returning id into v_id;

  update public.dm_groups
  set last_message_at = now(),
      last_message_preview = left(private.dm_preview(v_body, v_files), 140),
      last_message_sender_id = v_sender
  where id = p_group;

  return v_id;
end;
$$;

revoke all on function public.send_dm_group_message_media(uuid, text, jsonb) from public;
grant execute on function public.send_dm_group_message_media(uuid, text, jsonb) to authenticated;
