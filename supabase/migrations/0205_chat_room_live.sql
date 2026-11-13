-- Live sessions in community rooms: a room's OWNER goes live (camera and/or screen, with
-- the mic) and the people who can read the room watch, while the chat goes on.
--
-- The media never touches this database: it rides LiveKit Cloud (an SFU), and our server
-- only mints short-lived join tokens (server/utils/livekit.ts, server/api/rooms/[id]/live/*).
-- What lives here is the SESSION — who is live where, since when — so that:
--   - the room cards and the thread know a room is live: chat_rooms.live_session_id /
--     live_started_at, which ride chat_rooms' existing realtime publication (0121);
--   - the thread keeps a record: a `live` message, stamped with the duration (and the
--     recording, when the owner made one) when the session ends;
--   - members hear about it: one `room_live` notification each, at most every 30 minutes.
--
-- Ownership is chat_room_members.role = 'owner' (private.is_chat_room_owner, 0121), never
-- chat_rooms.creator_id: ownership moves when an owner leaves. Main has no owner, so it can
-- never go live. Every write goes through the SECURITY DEFINER RPCs below; the new columns
-- are not in chat_rooms' column UPDATE grant, and the session table grants SELECT only.
--
-- A host that vanishes (closed laptop, dead network) stops its 30 s heartbeat. A session
-- whose heartbeat is older than 90 s is over: room_live_status() closes it the first time
-- anyone looks, and start_room_live() closes it before opening the next one.
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. Sessions
-- ---------------------------------------------------------------------------------

create table if not exists public.chat_room_live_sessions (
  id            uuid primary key default gen_random_uuid(),
  room_id       uuid not null references public.chat_rooms (id) on delete cascade,
  host_id       uuid not null references public.profiles (id) on delete cascade,
  started_at    timestamptz not null default now(),
  heartbeat_at  timestamptz not null default now(),
  ended_at      timestamptz,
  -- {camera, screen, mic}: booleans only (normalized by start_room_live).
  sources       jsonb not null default '{}'::jsonb,
  recording     boolean not null default false,
  recording_url text,
  message_id    uuid references public.chat_room_messages (id) on delete set null,
  peak_viewers  integer not null default 0,
  constraint chat_room_live_sources_shape check (jsonb_typeof(sources) = 'object' and char_length(sources::text) <= 200),
  constraint chat_room_live_recording_url_len check (recording_url is null or char_length(recording_url) <= 1000)
);

create index if not exists chat_room_live_sessions_room_idx
  on public.chat_room_live_sessions (room_id, started_at desc);
-- One open session per room, whatever happens.
create unique index if not exists chat_room_live_sessions_one_open
  on public.chat_room_live_sessions (room_id) where ended_at is null;

alter table public.chat_room_live_sessions enable row level security;

drop policy if exists "Readers of a room see its live sessions" on public.chat_room_live_sessions;
create policy "Readers of a room see its live sessions"
  on public.chat_room_live_sessions for select
  using (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.chat_rooms r
      where r.id = room_id
        and (r.kind in ('main', 'public') or private.is_chat_room_member(r.id, (select auth.uid())))
    )
  );

revoke all on table public.chat_room_live_sessions from anon, authenticated;
grant select on table public.chat_room_live_sessions to authenticated;

-- What the cards read (chat_rooms is already in the realtime publication).
alter table public.chat_rooms
  add column if not exists live_session_id uuid references public.chat_room_live_sessions (id) on delete set null,
  add column if not exists live_started_at timestamptz;

-- ---------------------------------------------------------------------------------
-- 2. The `live` message
-- ---------------------------------------------------------------------------------
-- Written only by start_room_live (send_chat_message still refuses any kind it does not
-- list, so a client cannot forge one). media_meta carries {sessionId, sources}, and on end
-- {endedAt, durationMs, recordingUrl?}.

alter table public.chat_room_messages
  drop constraint if exists chat_room_messages_kind_check;
alter table public.chat_room_messages
  add constraint chat_room_messages_kind_check
  check (kind in ('text', 'image', 'video', 'gif', 'sticker', 'live'));

alter table public.chat_room_messages
  drop constraint if exists chat_room_messages_payload;
alter table public.chat_room_messages
  add constraint chat_room_messages_payload check (
    deleted_at is not null
    or case kind
      when 'text'    then body is not null and char_length(body) between 1 and 4000 and media_url is null
      when 'sticker' then body is not null and char_length(body) between 1 and 64   and media_url is null
      when 'image'   then media_url is not null and body is null
      when 'video'   then media_url is not null and body is null
      when 'gif'     then media_url is not null and body is null
      when 'live'    then media_meta is not null and body is null and media_url is null
      else false
    end
  );

-- ---------------------------------------------------------------------------------
-- 3. Notifications: `room_live` (house rule: the WHOLE list, 0179's plus the new type)
-- ---------------------------------------------------------------------------------

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in (
      'like', 'comment', 'follow', 'mention', 'reply', 'install',
      'connection_request', 'connection_accepted', 'comment_like',
      'collab_invite',
      'dao_result', 'dao_bounty', 'dao_alert',
      'room_live'
    ));

alter table public.profile_notifications
  add column if not exists chat_room_id uuid references public.chat_rooms (id) on delete cascade;

-- ---------------------------------------------------------------------------------
-- 4. RPCs
-- ---------------------------------------------------------------------------------

-- Close one session: stamp it, stamp its `live` message, clear the room's live columns.
-- Idempotent; a recording URL can arrive later (the upload finishes after the stream ends).
create or replace function private.close_room_live(
  p_session_id    uuid,
  p_recording_url text default null,
  p_peak_viewers  integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.chat_room_live_sessions;
  v_end timestamptz;
begin
  select * into v_s from public.chat_room_live_sessions where id = p_session_id for update;
  if not found then
    return;
  end if;
  v_end := coalesce(v_s.ended_at, least(now(), v_s.heartbeat_at + interval '90 seconds'));
  update public.chat_room_live_sessions
     set ended_at = v_end,
         recording_url = coalesce(p_recording_url, recording_url),
         peak_viewers = greatest(peak_viewers, coalesce(p_peak_viewers, 0))
   where id = p_session_id;
  if v_s.message_id is not null then
    update public.chat_room_messages
       set media_meta = coalesce(media_meta, '{}'::jsonb)
         || jsonb_build_object(
              'endedAt', v_end,
              'durationMs', floor(extract(epoch from (v_end - v_s.started_at)) * 1000)::bigint
            )
         || case when coalesce(p_recording_url, v_s.recording_url) is not null
              then jsonb_build_object('recordingUrl', coalesce(p_recording_url, v_s.recording_url))
              else '{}'::jsonb end
     where id = v_s.message_id;
  end if;
  update public.chat_rooms
     set live_session_id = null,
         live_started_at = null
   where id = v_s.room_id and live_session_id = p_session_id;
end;
$$;

revoke all on function private.close_room_live(uuid, text, integer) from public;

-- Go live. Owner only; not Main. Returns the session id.
create or replace function public.start_room_live(
  p_room_id   uuid,
  p_sources   jsonb,
  p_recording boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_room    public.chat_rooms;
  v_camera  boolean;
  v_screen  boolean;
  v_mic     boolean;
  v_sources jsonb;
  v_allowed boolean;
  v_recent  boolean;
  v_open    uuid;
  v_session uuid;
  v_msg     uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select * into v_room from public.chat_rooms where id = p_room_id;
  if not found then
    raise exception 'room_not_found';
  end if;
  if v_room.kind = 'main' then
    raise exception 'main_room';
  end if;
  if not private.is_chat_room_owner(p_room_id, v_uid) then
    raise exception 'not_owner';
  end if;
  if p_sources is null or jsonb_typeof(p_sources) <> 'object' then
    raise exception 'invalid_sources';
  end if;
  v_camera := coalesce(p_sources ->> 'camera', 'false') = 'true';
  v_screen := coalesce(p_sources ->> 'screen', 'false') = 'true';
  v_mic := coalesce(p_sources ->> 'mic', 'false') = 'true';
  if not (v_camera or v_screen) then
    raise exception 'invalid_sources';
  end if;
  v_sources := jsonb_build_object('camera', v_camera, 'screen', v_screen, 'mic', v_mic);

  select l.allowed into v_allowed from public.hit_rate_limit('room_live:' || v_uid::text, 5, 3600000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  -- A room that went live in the last half hour has already told its members.
  select exists (
    select 1 from public.chat_room_live_sessions s
    where s.room_id = p_room_id and s.started_at > now() - interval '30 minutes'
  ) into v_recent;

  -- Whatever is still open here (a crashed earlier session, a double click) ends now.
  for v_open in
    select s.id from public.chat_room_live_sessions s where s.room_id = p_room_id and s.ended_at is null
  loop
    perform private.close_room_live(v_open);
  end loop;

  insert into public.chat_room_live_sessions (room_id, host_id, sources, recording)
  values (p_room_id, v_uid, v_sources, coalesce(p_recording, false))
  returning id into v_session;

  insert into public.chat_room_messages (room_id, sender_id, kind, media_meta)
  values (p_room_id, v_uid, 'live', jsonb_build_object('sessionId', v_session, 'sources', v_sources))
  returning id into v_msg;

  update public.chat_room_live_sessions set message_id = v_msg where id = v_session;

  update public.chat_rooms
     set live_session_id = v_session,
         live_started_at = now(),
         last_message_at = now(),
         last_message_preview = '[live]',
         last_message_sender_id = v_uid
   where id = p_room_id;

  if not v_recent then
    insert into public.profile_notifications (recipient_id, actor_id, type, chat_room_id)
    select m.profile_id, v_uid, 'room_live', p_room_id
      from public.chat_room_members m
     where m.room_id = p_room_id and m.profile_id <> v_uid
     order by m.last_read_at desc nulls last
     limit 200;
  end if;

  return v_session;
end;
$$;

revoke all on function public.start_room_live(uuid, jsonb, boolean) from public, anon;
grant execute on function public.start_room_live(uuid, jsonb, boolean) to authenticated;

-- The host's keep-alive. False when the session is over (ended, or past the 4 h cap — which
-- ends it here).
create or replace function public.heartbeat_room_live(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_s   public.chat_room_live_sessions;
begin
  select * into v_s from public.chat_room_live_sessions where id = p_session_id;
  if not found or v_s.host_id is distinct from v_uid or v_s.ended_at is not null then
    return false;
  end if;
  if v_s.started_at < now() - interval '4 hours' then
    perform private.close_room_live(p_session_id);
    return false;
  end if;
  update public.chat_room_live_sessions set heartbeat_at = now() where id = p_session_id;
  return true;
end;
$$;

revoke all on function public.heartbeat_room_live(uuid) from public, anon;
grant execute on function public.heartbeat_room_live(uuid) to authenticated;

-- End (host only). Call again with the recording's URL once its upload lands.
create or replace function public.end_room_live(
  p_session_id    uuid,
  p_recording_url text default null,
  p_peak_viewers  integer default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_s   public.chat_room_live_sessions;
begin
  select * into v_s from public.chat_room_live_sessions where id = p_session_id;
  if not found or v_s.host_id is distinct from v_uid then
    return false;
  end if;
  -- Only a recording in the host's own room-live folder of the public posts bucket.
  if p_recording_url is not null and (
    char_length(p_recording_url) > 1000
    or p_recording_url not like 'https://%'
    or strpos(p_recording_url, '/profile-posts/' || v_uid::text || '/room-live/') = 0
  ) then
    raise exception 'invalid_recording';
  end if;
  perform private.close_room_live(p_session_id, p_recording_url, p_peak_viewers);
  return true;
end;
$$;

revoke all on function public.end_room_live(uuid, text, integer) from public, anon;
grant execute on function public.end_room_live(uuid, text, integer) to authenticated;

-- Is this room live right now? For anyone who can read the room; closes a session whose
-- host has gone quiet (the self-heal for hosts that vanished without saying goodbye).
create or replace function public.room_live_status(p_room_id uuid)
returns table (
  session_id uuid,
  host_id    uuid,
  started_at timestamptz,
  sources    jsonb,
  recording  boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_kind text;
  v_s    public.chat_room_live_sessions;
begin
  if v_uid is null then
    return;
  end if;
  select r.kind into v_kind from public.chat_rooms r where r.id = p_room_id;
  if v_kind is null or not (v_kind in ('main', 'public') or private.is_chat_room_member(p_room_id, v_uid)) then
    return;
  end if;
  select * into v_s from public.chat_room_live_sessions s
   where s.room_id = p_room_id and s.ended_at is null
   limit 1;
  if not found then
    return;
  end if;
  if v_s.heartbeat_at < now() - interval '90 seconds' then
    perform private.close_room_live(v_s.id);
    return;
  end if;
  return query select v_s.id, v_s.host_id, v_s.started_at, v_s.sources, v_s.recording;
end;
$$;

revoke all on function public.room_live_status(uuid) from public, anon;
grant execute on function public.room_live_status(uuid) to authenticated;
