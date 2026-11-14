-- A live screen pinned to a community room: the room's owner or a moderator attaches a
-- shared screen session they own (screen collab, 0129), and everyone who can read the room
-- watches it — read-only — inside the room.
--
-- Built for public rooms, which can mean a big audience:
--   - Spectators are NOT added to the collab roster, and the collab policies, presence and
--     cursors are untouched. Spectators never join `screen-collab:%` and never subscribe to
--     the collab tables through postgres_changes, which checks RLS per subscriber per row and
--     would cost O(audience) for every widget nudge.
--   - Instead, triggers on the session's layout and docs send one small NOTICE — what changed,
--     never the change itself, so the broadcast size limit never applies — on the private
--     topic `room-screen:<roomId>`, which room readers may receive and nobody may send on.
--   - Spectators then fetch what they need through room_screen_snapshot / room_screen_docs
--     (definer, room readers, rate-limited), with client-side jitter so a busy room doesn't
--     stampede.
--   - The conversation behind the screen (`widget-chat`) never leaves the roster. Connections
--     were never projected (0129). Spectators' sandboxes run widgets with market reads only
--     (app/widgets/bridge/spectatorGate.ts).
--
-- A screen detaches itself when its session ends (trigger) or when the room or session goes.
-- Main can't have one (it has no owner).
--
-- NOTE: no block comments in this file — Postgres nests them (see 0204).

-- ---------------------------------------------------------------------------------
-- 1. The attachment
-- ---------------------------------------------------------------------------------

alter table public.chat_rooms
  add column if not exists screen_session_id  uuid references public.screen_collab_sessions (id) on delete set null,
  add column if not exists screen_attached_at timestamptz;

-- One room per session.
create unique index if not exists chat_rooms_screen_session_idx
  on public.chat_rooms (screen_session_id) where screen_session_id is not null;

create or replace function public.attach_room_screen(p_room uuid, p_session uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_kind text;
  v_s    public.screen_collab_sessions;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind = 'main' then
    raise exception 'main_room';
  end if;
  if not private.can_moderate_chat_room(p_room, v_uid) then
    raise exception 'not_allowed';
  end if;
  select * into v_s from public.screen_collab_sessions where id = p_session;
  if not found or v_s.owner_id <> v_uid then
    raise exception 'not_your_screen';
  end if;
  if v_s.status <> 'live' then
    raise exception 'screen_not_live';
  end if;
  -- Moving a screen from another room detaches it there first (one room per session).
  update public.chat_rooms set screen_session_id = null, screen_attached_at = null
   where screen_session_id = p_session and id <> p_room;
  update public.chat_rooms set screen_session_id = p_session, screen_attached_at = now()
   where id = p_room;
end;
$$;

create or replace function public.detach_room_screen(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_session uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  select screen_session_id into v_session from public.chat_rooms where id = p_room;
  if v_session is null then
    return;
  end if;
  if not private.can_moderate_chat_room(p_room, v_uid)
     and not exists (select 1 from public.screen_collab_sessions s where s.id = v_session and s.owner_id = v_uid) then
    raise exception 'not_allowed';
  end if;
  update public.chat_rooms set screen_session_id = null, screen_attached_at = null where id = p_room;
end;
$$;

-- A session that ends (or pauses for good) leaves the room it was pinned to.
create or replace function private.room_screen_session_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'ended' and old.status is distinct from 'ended' then
    update public.chat_rooms set screen_session_id = null, screen_attached_at = null
     where screen_session_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists screen_collab_sessions_room_screen on public.screen_collab_sessions;
create trigger screen_collab_sessions_room_screen
  after update of status on public.screen_collab_sessions
  for each row execute procedure private.room_screen_session_status();

-- ---------------------------------------------------------------------------------
-- 2. Notices to spectators: what changed, never the change
-- ---------------------------------------------------------------------------------

-- 'room-screen:<uuid>' -> the room id; null for anything else. Never raises (the realtime
-- policy below runs for every topic in the project).
create or replace function private.room_screen_topic_room(p_topic text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_topic is null or p_topic not like 'room-screen:%' then
    return null;
  end if;
  return substr(p_topic, char_length('room-screen:') + 1)::uuid;
exception when others then
  return null;
end;
$$;

create or replace function private.room_screen_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room    uuid;
  v_session uuid := coalesce(new.session_id, old.session_id);
  v_payload jsonb;
begin
  select r.id into v_room from public.chat_rooms r where r.screen_session_id = v_session;
  if v_room is null then
    return null;
  end if;
  if tg_table_name = 'screen_collab_layout' then
    v_payload := jsonb_build_object('kind', 'layout', 'rev', new.rev);
  else
    -- The conversation behind the screen stays with the roster.
    if coalesce(new.collection, old.collection) = 'widget-chat' then
      return null;
    end if;
    v_payload := jsonb_build_object('kind', 'doc', 'collection', coalesce(new.collection, old.collection),
                                    'docId', coalesce(new.doc_id, old.doc_id));
  end if;
  begin
    perform realtime.send(v_payload, 'change', 'room-screen:' || v_room::text, true);
  exception when others then
    -- A notice must never fail the collab write that fired it.
    null;
  end;
  return null;
end;
$$;

drop trigger if exists screen_collab_layout_room_screen on public.screen_collab_layout;
create trigger screen_collab_layout_room_screen
  after insert or update on public.screen_collab_layout
  for each row execute procedure private.room_screen_notify();

drop trigger if exists screen_collab_docs_room_screen on public.screen_collab_docs;
create trigger screen_collab_docs_room_screen
  after insert or update on public.screen_collab_docs
  for each row execute procedure private.room_screen_notify();

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'realtime')
     and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'realtime' and c.relname = 'messages') then
    execute 'drop policy if exists "Room readers receive screen notices" on realtime.messages';
    execute $p$
      create policy "Room readers receive screen notices"
        on realtime.messages for select
        to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and realtime.topic() like 'room-screen:%'
          and private.can_read_chat_room(private.room_screen_topic_room(realtime.topic()), (select auth.uid()))
        )
    $p$;
  end if;
end
$$;

-- ---------------------------------------------------------------------------------
-- 3. What spectators read
-- ---------------------------------------------------------------------------------

-- The screen as it stands: its session, layout, and every doc but the conversation.
create or replace function public.room_screen_snapshot(p_room uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_session uuid;
  v_s       public.screen_collab_sessions;
  v_allowed boolean;
  v_layout  jsonb;
  v_rev     bigint;
  v_docs    jsonb;
begin
  if v_uid is null or not private.can_read_chat_room(p_room, v_uid) then
    return null;
  end if;
  select screen_session_id into v_session from public.chat_rooms where id = p_room;
  if v_session is null then
    return null;
  end if;
  select * into v_s from public.screen_collab_sessions where id = v_session;
  if not found or v_s.status <> 'live' or private.chat_room_blocked(v_s.owner_id, v_uid) then
    return null;
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_screen:' || v_uid::text, 30, 60000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  select layout, rev into v_layout, v_rev from public.screen_collab_layout where session_id = v_session;
  select coalesce(jsonb_agg(jsonb_build_object('collection', d.collection, 'docId', d.doc_id, 'data', d.data)), '[]'::jsonb)
    into v_docs
  from (
    select d.collection, d.doc_id, d.data
    from public.screen_collab_docs d
    where d.session_id = v_session and d.deleted = false and d.collection <> 'widget-chat'
    order by d.updated_at desc
    limit 400
  ) d;

  return jsonb_build_object(
    'sessionId', v_session,
    'title', v_s.title,
    'ownerId', v_s.owner_id,
    'layout', v_layout,
    'rev', v_rev,
    'docs', v_docs
  );
end;
$$;

-- Just these docs (after a notice): p_keys = [{collection, docId}], at most 50.
create or replace function public.room_screen_docs(p_room uuid, p_keys jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_session uuid;
  v_s       public.screen_collab_sessions;
  v_allowed boolean;
  v_docs    jsonb;
begin
  if v_uid is null or not private.can_read_chat_room(p_room, v_uid) then
    return '[]'::jsonb;
  end if;
  if p_keys is null or jsonb_typeof(p_keys) <> 'array' or jsonb_array_length(p_keys) > 50 then
    raise exception 'invalid_keys';
  end if;
  select screen_session_id into v_session from public.chat_rooms where id = p_room;
  select * into v_s from public.screen_collab_sessions where id = v_session;
  if v_session is null or v_s.status <> 'live' or private.chat_room_blocked(v_s.owner_id, v_uid) then
    return '[]'::jsonb;
  end if;
  select l.allowed into v_allowed from public.hit_rate_limit('room_screen_docs:' || v_uid::text, 120, 60000) l;
  if not coalesce(v_allowed, true) then
    raise exception 'rate_limited';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('collection', d.collection, 'docId', d.doc_id, 'data', d.data, 'deleted', d.deleted)), '[]'::jsonb)
    into v_docs
  from public.screen_collab_docs d
  join jsonb_to_recordset(p_keys) as k(collection text, "docId" text)
    on d.collection = k.collection and d.doc_id = k."docId"
  where d.session_id = v_session and d.collection <> 'widget-chat';
  return v_docs;
end;
$$;

-- ---------------------------------------------------------------------------------
-- 4. Grants
-- ---------------------------------------------------------------------------------

revoke all on function public.attach_room_screen(uuid, uuid) from public, anon;
revoke all on function public.detach_room_screen(uuid) from public, anon;
revoke all on function public.room_screen_snapshot(uuid) from public, anon;
revoke all on function public.room_screen_docs(uuid, jsonb) from public, anon;

grant execute on function public.attach_room_screen(uuid, uuid) to authenticated;
grant execute on function public.detach_room_screen(uuid) to authenticated;
grant execute on function public.room_screen_snapshot(uuid) to authenticated;
grant execute on function public.room_screen_docs(uuid, jsonb) to authenticated;
