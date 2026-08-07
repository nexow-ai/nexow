-- Room cover media, denormalized stats (messages/assets), and a lightweight
-- presence heartbeat for "members online" — extends 0121_chat_rooms.sql.
--
-- Stats split into two different mechanisms on purpose:
--   message_count / asset_count are event-driven (a message is sent or
--   soft-deleted) so a trigger-maintained counter, exactly like 0121's
--   member_count, is the right tool.
--   "online now" is NOT event-driven — it has to decay when someone goes
--   idle with no new write to hang a trigger off. A denormalized counter
--   can't express that, so this is a small presence table instead
--   (chat_room_presence), upserted by a heartbeat RPC the client calls
--   every ~30s while a room is open, and read as a time-windowed count
--   ("active in the last 2 minutes") rather than a live socket count. This
--   mirrors user_devices.last_seen_at (0086) — the same heartbeat-over-
--   realtime tradeoff this codebase already makes for "is this device
--   still connected."
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- Cover media + stats columns.
-- ---------------------------------------------------------------------------
alter table public.chat_rooms
  add column if not exists cover_url text,
  add column if not exists cover_kind text,
  add column if not exists message_count integer not null default 0,
  add column if not exists asset_count integer not null default 0;

alter table public.chat_rooms
  drop constraint if exists chat_rooms_cover_kind;
alter table public.chat_rooms
  add constraint chat_rooms_cover_kind check (cover_kind is null or cover_kind in ('image', 'video'));

alter table public.chat_rooms
  drop constraint if exists chat_rooms_cover_shape;
alter table public.chat_rooms
  add constraint chat_rooms_cover_shape check ((cover_url is null) = (cover_kind is null));

grant update (cover_url, cover_kind) on table public.chat_rooms to authenticated;

-- ---------------------------------------------------------------------------
-- message_count / asset_count: maintained by a trigger, same shape as
-- 0121's chat_room_member_count_sync. asset_count covers kinds a "shared
-- media" stat actually means: image/video/gif, not text or a sticker glyph.
-- ---------------------------------------------------------------------------
create or replace function private.chat_room_message_stats_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.chat_rooms
    set message_count = message_count + 1,
        asset_count = asset_count + (case when new.kind in ('image', 'video', 'gif') then 1 else 0 end)
    where id = new.room_id;
  elsif tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then
    -- A soft delete (the only UPDATE this table's RPCs perform) retracts the
    -- message from both counts — "shared" shouldn't count something the
    -- sender pulled back.
    update public.chat_rooms
    set message_count = greatest(message_count - 1, 0),
        asset_count = greatest(asset_count - (case when new.kind in ('image', 'video', 'gif') then 1 else 0 end), 0)
    where id = new.room_id;
  end if;
  return null;
end;
$$;

drop trigger if exists chat_room_messages_stats_sync on public.chat_room_messages;
create trigger chat_room_messages_stats_sync
  after insert or update on public.chat_room_messages
  for each row execute procedure private.chat_room_message_stats_sync();

-- Backfill: any chat_room_messages rows written before this migration (the
-- Main room can already have live traffic) aren't reflected by the trigger,
-- which only fires on rows written after it's created.
update public.chat_rooms r
set message_count = sub.msg_count,
    asset_count = sub.asset_count
from (
  select
    room_id,
    count(*) filter (where deleted_at is null) as msg_count,
    count(*) filter (where deleted_at is null and kind in ('image', 'video', 'gif')) as asset_count
  from public.chat_room_messages
  group by room_id
) sub
where r.id = sub.room_id;

-- ---------------------------------------------------------------------------
-- create_chat_room: widened with two trailing optional params (cover). This
-- is a DROP + CREATE, not a bare CREATE OR REPLACE — appending parameters
-- changes the function's signature, and Postgres treats a changed signature
-- as a second overload rather than a replacement (see the RPC-overload-drift
-- lesson from prior work: re-defining with a stale/changed param list leaves
-- the OLD overload live, which PostgREST can still resolve to). Dropping the
-- old 4-arg signature first guarantees exactly one create_chat_room exists.
-- ---------------------------------------------------------------------------
drop function if exists public.create_chat_room(text, text, text, uuid[]);

create or replace function public.create_chat_room(
  p_kind text,
  p_title text,
  p_description text default null,
  p_member_ids uuid[] default '{}',
  p_cover_url text default null,
  p_cover_kind text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid := auth.uid();
  v_room    uuid;
  v_member  uuid;
  v_members uuid[];
begin
  if v_creator is null then
    raise exception 'not_signed_in';
  end if;
  if p_kind not in ('public', 'private') then
    raise exception 'invalid_kind';
  end if;
  if p_cover_url is not null and p_cover_kind not in ('image', 'video') then
    raise exception 'invalid_cover';
  end if;

  select array_agg(distinct m) into v_members
  from unnest(coalesce(p_member_ids, '{}')) as m
  where m is not null and m <> v_creator;

  if p_kind = 'public' and v_members is not null and array_length(v_members, 1) > 0 then
    raise exception 'invalid_kind';
  end if;

  if p_kind = 'private' and v_members is not null then
    if array_length(v_members, 1) > 49 then
      raise exception 'too_many_members';
    end if;
    foreach v_member in array v_members loop
      if not public.are_friends(v_creator, v_member) then
        raise exception 'not_a_friend';
      end if;
    end loop;
  end if;

  insert into public.chat_rooms (kind, title, description, creator_id, cover_url, cover_kind)
  values (p_kind, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), v_creator, p_cover_url, p_cover_kind)
  returning id into v_room;

  insert into public.chat_room_members (room_id, profile_id, role, added_by, last_read_at)
  values (v_room, v_creator, 'owner', v_creator, now());

  if v_members is not null then
    foreach v_member in array v_members loop
      insert into public.chat_room_members (room_id, profile_id, added_by)
      values (v_room, v_member, v_creator);
    end loop;
  end if;

  return v_room;
end;
$$;

grant execute on function public.create_chat_room(text, text, text, uuid[], text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- chat_room_presence: one row per (room, active member), advanced by a
-- heartbeat while the room is open. Read as "count of rows newer than N" —
-- there is no separate cleanup job; the write path prunes its own room's
-- stale rows (see touch_room_presence) so the table self-bounds.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_room_presence (
  room_id        uuid not null references public.chat_rooms(id) on delete cascade,
  profile_id     uuid not null references public.profiles(id) on delete cascade,
  last_active_at timestamptz not null default now(),

  primary key (room_id, profile_id)
);

create index if not exists chat_room_presence_room_active_idx
  on public.chat_room_presence (room_id, last_active_at desc);

alter table public.chat_room_presence enable row level security;

-- Read access mirrors chat_rooms' own SELECT policy: open for main/public,
-- membership-gated for private. Presence rows carry no sensitive payload
-- (just "this profile id was active recently"), so there's no reason to gate
-- them tighter than the room itself.
drop policy if exists "Anyone who can read the room can read its presence" on public.chat_room_presence;
create policy "Anyone who can read the room can read its presence"
  on public.chat_room_presence for select
  using (
    exists (
      select 1 from public.chat_rooms r
      where r.id = room_id
        and (r.kind in ('main', 'public') or private.is_chat_room_member(r.id, (select auth.uid())))
    )
  );

grant select on table public.chat_room_presence to authenticated;
-- No insert/update grant — writes go through touch_room_presence only.

create or replace function public.touch_room_presence(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not private.is_chat_room_member(p_room, v_uid) then
    raise exception 'not_a_member';
  end if;

  delete from public.chat_room_presence
  where room_id = p_room and last_active_at < now() - interval '10 minutes';

  insert into public.chat_room_presence (room_id, profile_id, last_active_at)
  values (p_room, v_uid, now())
  on conflict (room_id, profile_id) do update set last_active_at = excluded.last_active_at;
end;
$$;

grant execute on function public.touch_room_presence(uuid) to authenticated;
