-- Community Chat: a single global Main room everyone can post in, plus
-- user-created Public rooms (open, listed in a global directory, anyone may
-- join) and Private rooms (invite-only, members added from the adder's mutual
-- friends only).
--
-- This is a sibling to dm_groups (0046), not a reuse of it: dm_groups is
-- closed at creation, capped at 12, contacts-only, with no directory and no
-- add/remove-member RPC — built for small private group DMs, not open
-- community rooms. The access-control shape (security-definer membership
-- helper to dodge recursive RLS on the member table, RPC-only writes, the
-- shared rate guard, idempotent realtime publication adds) is copied from it
-- deliberately; the tables are not, so loosening dm_groups' invariants for an
-- open directory never risks the existing DM feature.
--
-- The Main room is a singleton enforced by a partial unique index on
-- (kind) where kind = 'main' — no row ever appears in chat_room_members for
-- it; membership for kind='main' is "any authenticated profile", granted by
-- private.is_chat_room_member() below, not by row presence. This means Main
-- needs no join step and can never be left.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- Tables.
-- ---------------------------------------------------------------------------
create table if not exists public.chat_rooms (
  id                     uuid primary key default gen_random_uuid(),
  kind                   text not null check (kind in ('main', 'public', 'private')),
  title                  text not null,
  description            text,
  -- Unlike dm_groups.creator_id (on delete cascade — a DM group is the
  -- creator's own private space), a chat room is a shared community space
  -- that must survive its creator's account being deleted.
  creator_id             uuid references public.profiles(id) on delete set null,
  member_count           integer not null default 0,
  created_at             timestamptz not null default now(),
  last_message_at        timestamptz not null default now(),
  last_message_preview   text,
  last_message_sender_id uuid references public.profiles(id) on delete set null,

  constraint chat_rooms_title_len check (char_length(btrim(title)) between 1 and 80),
  constraint chat_rooms_description_len check (description is null or char_length(description) <= 280),
  constraint chat_rooms_creator_required check (kind = 'main' or creator_id is not null)
);

-- Enforces the Main-room singleton without a special-cased row id anywhere in
-- app code: app code just queries `kind = 'main'`.
create unique index if not exists chat_rooms_one_main_idx
  on public.chat_rooms (kind) where kind = 'main';
create index if not exists chat_rooms_kind_activity_idx
  on public.chat_rooms (kind, last_message_at desc);

create table if not exists public.chat_room_members (
  room_id      uuid not null references public.chat_rooms(id) on delete cascade,
  profile_id   uuid not null references public.profiles(id) on delete cascade,
  role         text not null default 'member' check (role in ('owner', 'member')),
  added_by     uuid references public.profiles(id) on delete set null,
  joined_at    timestamptz not null default now(),
  last_read_at timestamptz,

  primary key (room_id, profile_id)
);

create index if not exists chat_room_members_profile_idx
  on public.chat_room_members (profile_id);

create table if not exists public.chat_room_messages (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.chat_rooms(id) on delete cascade,
  sender_id   uuid not null references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('text', 'image', 'video', 'gif', 'sticker')),
  body        text,
  media_url   text,
  media_meta  jsonb,
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz,

  -- Mirrors 0082's lesson: a CASE with no ELSE evaluates to NULL on an
  -- unmatched kind and a NULL CHECK silently PASSES — so this always ends in
  -- `else false`. `deleted_at is not null` short-circuits the shape check for
  -- soft-deleted rows, whose body/media are nulled out by delete_chat_message().
  constraint chat_room_messages_payload check (
    deleted_at is not null
    or case kind
      when 'text'    then body is not null and char_length(body) between 1 and 4000 and media_url is null
      when 'sticker' then body is not null and char_length(body) between 1 and 64   and media_url is null
      when 'image'   then media_url is not null and body is null
      when 'video'   then media_url is not null and body is null
      when 'gif'     then media_url is not null and body is null
      else false
    end
  ),
  constraint chat_room_messages_media_meta_len check (media_meta is null or char_length(media_meta::text) <= 4000)
);

create index if not exists chat_room_messages_room_created_idx
  on public.chat_room_messages (room_id, created_at desc);
create index if not exists chat_room_messages_sender_created_idx
  on public.chat_room_messages (sender_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Security-definer helpers (schema `private`, created by 0043) — avoid
-- recursive RLS on chat_room_members by routing membership checks through a
-- function instead of a policy that queries its own table.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.is_chat_room_member(p_room uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_profile is not null and (
    exists (select 1 from public.chat_rooms r where r.id = p_room and r.kind = 'main')
    or exists (
      select 1 from public.chat_room_members m
      where m.room_id = p_room and m.profile_id = p_profile
    )
  );
$$;

create or replace function private.is_chat_room_owner(p_room uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_room_members m
    where m.room_id = p_room and m.profile_id = p_profile and m.role = 'owner'
  );
$$;

-- Belt-and-suspenders: none of the RPCs below ever insert a membership row for
-- a Main room, but a future bug shouldn't be able to create one either.
create or replace function private.chat_room_members_reject_main()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.chat_rooms r where r.id = new.room_id and r.kind = 'main') then
    raise exception 'main_room_has_no_members';
  end if;
  return new;
end;
$$;

drop trigger if exists chat_room_members_reject_main on public.chat_room_members;
create trigger chat_room_members_reject_main
  before insert on public.chat_room_members
  for each row execute procedure private.chat_room_members_reject_main();

create or replace function private.chat_room_member_count_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.chat_rooms set member_count = member_count + 1 where id = new.room_id;
  elsif tg_op = 'DELETE' then
    update public.chat_rooms set member_count = greatest(member_count - 1, 0) where id = old.room_id;
  end if;
  return null;
end;
$$;

drop trigger if exists chat_room_members_count_sync on public.chat_room_members;
create trigger chat_room_members_count_sync
  after insert or delete on public.chat_room_members
  for each row execute procedure private.chat_room_member_count_sync();

-- New ground vs. dm_groups: a public/private room has ongoing membership
-- management (unlike a closed-at-creation DM group), so an owner leaving must
-- not orphan the room. Promotes the earliest-joined remaining member.
create or replace function private.chat_room_promote_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next uuid;
begin
  if old.role <> 'owner' then
    return null;
  end if;
  if exists (select 1 from public.chat_room_members where room_id = old.room_id and role = 'owner') then
    return null;
  end if;

  select profile_id into v_next
  from public.chat_room_members
  where room_id = old.room_id
  order by joined_at asc
  limit 1;

  if v_next is not null then
    update public.chat_room_members
    set role = 'owner'
    where room_id = old.room_id and profile_id = v_next;
  end if;

  return null;
end;
$$;

drop trigger if exists chat_room_members_promote_owner on public.chat_room_members;
create trigger chat_room_members_promote_owner
  after delete on public.chat_room_members
  for each row execute procedure private.chat_room_promote_owner();

-- ---------------------------------------------------------------------------
-- RLS. Reads are policy-gated; writes go through the RPCs below (security
-- definer, so they need no matching insert/update grant on the tables) except
-- for a handful of self-service row operations RLS covers directly: leaving a
-- room, an owner removing a member, updating your own read cursor, an owner
-- renaming/redescribing their room, an owner deleting their (non-Main) room.
-- ---------------------------------------------------------------------------
alter table public.chat_rooms enable row level security;
alter table public.chat_room_members enable row level security;
alter table public.chat_room_messages enable row level security;

drop policy if exists "Community members browse and read their rooms" on public.chat_rooms;
create policy "Community members browse and read their rooms"
  on public.chat_rooms for select
  using (
    (select auth.uid()) is not null
    and (kind in ('main', 'public') or private.is_chat_room_member(id, (select auth.uid())))
  );

drop policy if exists "Owners update their room" on public.chat_rooms;
create policy "Owners update their room"
  on public.chat_rooms for update
  using (private.is_chat_room_owner(id, (select auth.uid())))
  with check (private.is_chat_room_owner(id, (select auth.uid())));

drop policy if exists "Owners delete their room" on public.chat_rooms;
create policy "Owners delete their room"
  on public.chat_rooms for delete
  using (kind <> 'main' and private.is_chat_room_owner(id, (select auth.uid())));

drop policy if exists "Room members read the roster" on public.chat_room_members;
create policy "Room members read the roster"
  on public.chat_room_members for select
  using (private.is_chat_room_member(room_id, (select auth.uid())));

drop policy if exists "Members update their own membership" on public.chat_room_members;
create policy "Members update their own membership"
  on public.chat_room_members for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

-- New vs. dm_group_members (which only ever allowed self-delete): an owner
-- may also remove another member, since private rooms need ongoing moderation
-- that a closed-at-creation DM group never had to support.
drop policy if exists "Members leave, owners remove members" on public.chat_room_members;
create policy "Members leave, owners remove members"
  on public.chat_room_members for delete
  using (
    (select auth.uid()) = profile_id
    or private.is_chat_room_owner(room_id, (select auth.uid()))
  );

-- Membership-gated, and — same server-enforced idiom can_view_post() (0078)
-- already establishes for the profile feed — excludes any message whose
-- sender is blocked-by-or-blocks the viewer. A blocked user's Main-room posts
-- never leave Postgres for a blocker's client; this isn't a client-side filter.
drop policy if exists "Room members read messages, minus blocked authors" on public.chat_room_messages;
create policy "Room members read messages, minus blocked authors"
  on public.chat_room_messages for select
  using (
    private.is_chat_room_member(room_id, (select auth.uid()))
    and not exists (
      select 1 from public.profile_blocks b
      where (b.blocker_id = (select auth.uid()) and b.blocked_id = sender_id)
         or (b.blocker_id = sender_id and b.blocked_id = (select auth.uid()))
    )
  );

grant select on table public.chat_rooms, public.chat_room_members, public.chat_room_messages to authenticated;
grant update (title, description), delete on table public.chat_rooms to authenticated;
grant update (last_read_at), delete on table public.chat_room_members to authenticated;

-- ---------------------------------------------------------------------------
-- create_chat_room: kind is 'public' or 'private' only (never 'main', which
-- is seeded once below and never created by a user). Private rooms may seed
-- initial members, each of whom must already be a mutual friend of the
-- creator; public rooms take no initial member list beyond the creator.
-- ---------------------------------------------------------------------------
create or replace function public.create_chat_room(
  p_kind text,
  p_title text,
  p_description text default null,
  p_member_ids uuid[] default '{}'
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

  insert into public.chat_rooms (kind, title, description, creator_id)
  values (p_kind, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), v_creator)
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

grant execute on function public.create_chat_room(text, text, text, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- join_public_room: self-service, open directory — the whole point of a
-- public room. Idempotent (re-joining is a no-op, not an error).
-- ---------------------------------------------------------------------------
create or replace function public.join_public_room(p_room uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_kind text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind <> 'public' then
    raise exception 'not_a_public_room';
  end if;

  insert into public.chat_room_members (room_id, profile_id, added_by, last_read_at)
  values (p_room, v_uid, v_uid, now())
  on conflict (room_id, profile_id) do nothing;
end;
$$;

grant execute on function public.join_public_room(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- add_private_room_member: fully new — dm_groups is closed at creation and
-- never needed this. The adder must already be a member; the invitee must be
-- the ADDER's mutual friend (not necessarily the room creator's), matching
-- "members add people from their own contacts" rather than gating every
-- invite through the original creator.
-- ---------------------------------------------------------------------------
create or replace function public.add_private_room_member(p_room uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_adder uuid := auth.uid();
  v_kind  text;
  v_count integer;
begin
  if v_adder is null then
    raise exception 'not_signed_in';
  end if;
  if p_profile = v_adder then
    raise exception 'invalid_member';
  end if;

  select kind into v_kind from public.chat_rooms where id = p_room;
  if v_kind is null then
    raise exception 'room_not_found';
  end if;
  if v_kind <> 'private' then
    raise exception 'not_a_private_room';
  end if;
  if not private.is_chat_room_member(p_room, v_adder) then
    raise exception 'not_a_member';
  end if;
  if not public.are_friends(v_adder, p_profile) then
    raise exception 'not_a_friend';
  end if;

  select count(*) into v_count from public.chat_room_members where room_id = p_room;
  if v_count >= 50 then
    raise exception 'too_many_members';
  end if;

  insert into public.chat_room_members (room_id, profile_id, added_by)
  values (p_room, p_profile, v_adder)
  on conflict (room_id, profile_id) do nothing;
end;
$$;

grant execute on function public.add_private_room_member(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- send_chat_message: member-only, generalized over 5 kinds (dm_group_messages
-- only ever had one). Denormalizes the room's last-message preview.
-- ---------------------------------------------------------------------------
create or replace function public.send_chat_message(
  p_room       uuid,
  p_kind       text,
  p_body       text default null,
  p_media_url  text default null,
  p_media_meta jsonb default null
)
returns public.chat_room_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender  uuid := auth.uid();
  v_body    text := nullif(btrim(coalesce(p_body, '')), '');
  v_row     public.chat_room_messages;
  v_preview text;
begin
  if v_sender is null then
    raise exception 'not_signed_in';
  end if;
  if not private.is_chat_room_member(p_room, v_sender) then
    raise exception 'not_a_member';
  end if;
  if p_kind not in ('text', 'image', 'video', 'gif', 'sticker') then
    raise exception 'invalid_kind';
  end if;
  if p_kind in ('text', 'sticker') and v_body is null then
    raise exception 'empty_body';
  end if;
  if p_kind in ('image', 'video', 'gif') and p_media_url is null then
    raise exception 'missing_media';
  end if;

  insert into public.chat_room_messages (room_id, sender_id, kind, body, media_url, media_meta)
  values (p_room, v_sender, p_kind, v_body, p_media_url, p_media_meta)
  returning * into v_row;

  v_preview := case p_kind
    when 'text'    then left(v_body, 140)
    when 'sticker' then left(v_body, 140)
    else '[' || p_kind || ']'
  end;

  update public.chat_rooms
  set last_message_at = now(),
      last_message_preview = v_preview,
      last_message_sender_id = v_sender
  where id = p_room;

  return v_row;
end;
$$;

grant execute on function public.send_chat_message(uuid, text, text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- delete_chat_message: sender-only soft delete. deleted_at short-circuits the
-- payload CHECK (see the table comment above) so nulling body/media is legal
-- regardless of the row's kind.
-- ---------------------------------------------------------------------------
create or replace function public.delete_chat_message(p_message uuid)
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

  update public.chat_room_messages
  set body = null, media_url = null, media_meta = null, deleted_at = now()
  where id = p_message and sender_id = v_uid and deleted_at is null;

  if not found then
    raise exception 'not_found';
  end if;
end;
$$;

grant execute on function public.delete_chat_message(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Rate guards — straight reuse of private.community_rate_guard (0043), same
-- caps already applied to dm_messages/dm_group_messages.
-- ---------------------------------------------------------------------------
drop trigger if exists chat_rooms_rate_guard on public.chat_rooms;
create trigger chat_rooms_rate_guard
  before insert on public.chat_rooms
  for each row execute procedure private.community_rate_guard('creator_id', '3', '20');

drop trigger if exists chat_room_messages_rate_guard on public.chat_room_messages;
create trigger chat_room_messages_rate_guard
  before insert on public.chat_room_messages
  for each row execute procedure private.community_rate_guard('sender_id', '30', '600');

-- ---------------------------------------------------------------------------
-- Realtime (idempotent add): room list refresh, roster changes, live messages.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_rooms'
  ) then
    alter publication supabase_realtime add table public.chat_rooms;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_room_members'
  ) then
    alter publication supabase_realtime add table public.chat_room_members;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_room_messages'
  ) then
    alter publication supabase_realtime add table public.chat_room_messages;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Seed the Main room (idempotent — the partial unique index would reject a
-- second one anyway, but this avoids relying on that for normal operation).
-- ---------------------------------------------------------------------------
insert into public.chat_rooms (kind, title)
select 'main', 'Main'
where not exists (select 1 from public.chat_rooms where kind = 'main');
