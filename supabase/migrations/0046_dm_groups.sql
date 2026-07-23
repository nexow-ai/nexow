-- Group DMs v1: named groups whose members are mutual contacts of the creator.
--
-- Access model mirrors 1:1 DMs: membership gates everything (RLS through a
-- security-definer helper to avoid recursive member-table policies), writes go
-- through RPCs (create_dm_group / send_dm_group_message) so invariants — the
-- contacts rule, member caps, preview denormalization — can't be bypassed, and
-- the social rate guard covers group messages too. Unread = last_message_at
-- beyond the member's own last_read_at (member row is self-updatable).

create table if not exists public.dm_groups (
  id                     uuid primary key default gen_random_uuid(),
  creator_id             uuid not null references public.profiles(id) on delete cascade,
  title                  text not null,
  created_at             timestamptz not null default now(),
  last_message_at        timestamptz not null default now(),
  last_message_preview   text,
  last_message_sender_id uuid references public.profiles(id) on delete set null,

  constraint dm_groups_title_len check (char_length(btrim(title)) between 1 and 80)
);

create index if not exists dm_groups_recent_idx
  on public.dm_groups (last_message_at desc);

create table if not exists public.dm_group_members (
  group_id     uuid not null references public.dm_groups(id) on delete cascade,
  profile_id   uuid not null references public.profiles(id) on delete cascade,
  added_by     uuid references public.profiles(id) on delete set null,
  joined_at    timestamptz not null default now(),
  last_read_at timestamptz,

  primary key (group_id, profile_id)
);

create index if not exists dm_group_members_profile_idx
  on public.dm_group_members (profile_id);

create table if not exists public.dm_group_messages (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references public.dm_groups(id) on delete cascade,
  sender_id  uuid not null references public.profiles(id) on delete cascade,
  body       text not null,
  created_at timestamptz not null default now(),

  constraint dm_group_messages_body_len check (char_length(body) between 1 and 4000)
);

create index if not exists dm_group_messages_group_created_idx
  on public.dm_group_messages (group_id, created_at desc);
create index if not exists dm_group_messages_sender_created_idx
  on public.dm_group_messages (sender_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Membership helper: security definer so member-table policies don't recurse.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

create or replace function private.is_dm_group_member(p_group uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.dm_group_members m
    where m.group_id = p_group and m.profile_id = p_profile
  );
$$;

-- ---------------------------------------------------------------------------
-- RLS: members read; writes go through the RPCs below (no generic insert
-- policies). Members may update their own membership row (read cursor) and
-- leave (delete own row).
-- ---------------------------------------------------------------------------
alter table public.dm_groups enable row level security;
alter table public.dm_group_members enable row level security;
alter table public.dm_group_messages enable row level security;

drop policy if exists "Members read their groups" on public.dm_groups;
create policy "Members read their groups"
  on public.dm_groups for select
  using (private.is_dm_group_member(id, (select auth.uid())));

drop policy if exists "Members read group membership" on public.dm_group_members;
create policy "Members read group membership"
  on public.dm_group_members for select
  using (private.is_dm_group_member(group_id, (select auth.uid())));

drop policy if exists "Members update their own membership" on public.dm_group_members;
create policy "Members update their own membership"
  on public.dm_group_members for update
  using ((select auth.uid()) = profile_id)
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Members leave groups" on public.dm_group_members;
create policy "Members leave groups"
  on public.dm_group_members for delete
  using ((select auth.uid()) = profile_id);

drop policy if exists "Members read group messages" on public.dm_group_messages;
create policy "Members read group messages"
  on public.dm_group_messages for select
  using (private.is_dm_group_member(group_id, (select auth.uid())));

grant select on table public.dm_groups, public.dm_group_members, public.dm_group_messages to authenticated;
grant update (last_read_at), delete on table public.dm_group_members to authenticated;

-- ---------------------------------------------------------------------------
-- create_dm_group: creator + up to 11 mutual contacts.
-- ---------------------------------------------------------------------------
create or replace function public.create_dm_group(p_title text, p_members uuid[])
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_creator uuid := auth.uid();
  v_group   uuid;
  v_member  uuid;
  v_members uuid[];
begin
  if v_creator is null then
    raise exception 'not_signed_in';
  end if;

  select array_agg(distinct m) into v_members
  from unnest(coalesce(p_members, '{}')) as m
  where m is not null and m <> v_creator;

  if v_members is null or array_length(v_members, 1) < 1 then
    raise exception 'members_required';
  end if;
  if array_length(v_members, 1) > 11 then
    raise exception 'too_many_members';
  end if;

  foreach v_member in array v_members loop
    if not exists (
      select 1 from public.profile_contacts ct
      where v_creator in (ct.profile_a, ct.profile_b)
        and v_member in (ct.profile_a, ct.profile_b)
    ) then
      raise exception 'not_a_contact';
    end if;
  end loop;

  insert into public.dm_groups (creator_id, title)
  values (v_creator, btrim(p_title))
  returning id into v_group;

  insert into public.dm_group_members (group_id, profile_id, added_by, last_read_at)
  values (v_group, v_creator, v_creator, now());

  foreach v_member in array v_members loop
    insert into public.dm_group_members (group_id, profile_id, added_by)
    values (v_group, v_member, v_creator);
  end loop;

  return v_group;
end;
$$;

grant execute on function public.create_dm_group(text, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- send_dm_group_message: member-only; denormalizes the group preview.
-- ---------------------------------------------------------------------------
create or replace function public.send_dm_group_message(p_group uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender uuid := auth.uid();
  v_id     uuid;
  v_body   text := btrim(coalesce(p_body, ''));
begin
  if v_sender is null then
    raise exception 'not_signed_in';
  end if;
  if not private.is_dm_group_member(p_group, v_sender) then
    raise exception 'not_a_member';
  end if;
  if char_length(v_body) < 1 then
    raise exception 'empty_body';
  end if;

  insert into public.dm_group_messages (group_id, sender_id, body)
  values (p_group, v_sender, v_body)
  returning id into v_id;

  update public.dm_groups
  set last_message_at = now(),
      last_message_preview = left(v_body, 140),
      last_message_sender_id = v_sender
  where id = p_group;

  return v_id;
end;
$$;

grant execute on function public.send_dm_group_message(uuid, text) to authenticated;

-- Same write throttle as 1:1 DMs.
drop trigger if exists dm_group_messages_rate_guard on public.dm_group_messages;
create trigger dm_group_messages_rate_guard
  before insert on public.dm_group_messages
  for each row execute procedure private.community_rate_guard('sender_id', '30', '600');

-- ---------------------------------------------------------------------------
-- Realtime (idempotent add): group list refresh + live messages.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_groups'
  ) then
    alter publication supabase_realtime add table public.dm_groups;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_group_messages'
  ) then
    alter publication supabase_realtime add table public.dm_group_messages;
  end if;
end $$;
