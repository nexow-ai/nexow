-- Group membership becomes a reading window, and any member manages members.
--
-- THE RULES.
--
--   1. Any member adds or removes any other member (the creator included).
--      Adding still asks that the person added be the adder's friend, and the
--      group stays at 12 active members.
--   2. A member added to a group reads what is sent from their arrival on,
--      never what was said before it.
--   3. Leaving, or being removed, ends the window: the former member keeps
--      reading what was sent while they were in, read-only, and nothing after.
--      They can no longer write, react, see the calendar or join calls.
--
-- HOW.
--
--   * `dm_group_members` keeps the row of a former member: `left_at` closes
--     the window, `removed_by` says who closed it (null when they left on
--     their own). `joined_at` (0046) opens it. A former member who is added
--     again starts a new window at that moment, like anyone added.
--   * Direct writes to `dm_group_members` are the read cursor only: the
--     window columns change through `manage_dm_group` / `leave_dm_group`.
--   * `private.is_dm_group_member` now means ACTIVE member. Every write path
--     (send, edit, react, events, calls, media uploads, rename, manage) and
--     every live feature already goes through it, so none of them needs to
--     change to shut a former member out.
--   * `private.dm_group_reads(group, profile, at)` answers "was this person in
--     the group at that moment". Message and reaction reads use it, so a new
--     member does not read the backlog and a former one keeps theirs.
--   * Media: a former member still opens the photos of their own history.
--     Object paths are random and only learned from a readable message, so
--     reading needs any membership row, uploading an active one.
--   * `dm_groups` stays readable by active members only: its denormalized
--     preview names the latest message, which a former member must not see.
--     Their inbox row comes from `dm_inbox_groups()` (next migration).
--
-- EXISTING DATA. Groups created before this migration keep every message
-- their current members could read: `joined_at` is moved back to the group's
-- creation for them, so the rule applies to additions from now on and nobody
-- loses history on deploy.
--
-- COMPATIBILITY. Old clients keep working: the membership list they read
-- still shows active members only, and the self-delete they use to leave
-- (0046) still removes the row outright, as it always did. New clients leave
-- through `leave_dm_group()`, which keeps the history.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------
alter table public.dm_group_members
  add column if not exists left_at    timestamptz,
  add column if not exists removed_by uuid references public.profiles(id) on delete set null;

alter table public.dm_group_members drop constraint if exists dm_group_members_window;
alter table public.dm_group_members add constraint dm_group_members_window
  check (left_at is null or left_at >= joined_at);

create index if not exists dm_group_members_active_idx
  on public.dm_group_members (group_id) where left_at is null;

-- The window is the server's to set. 0046 granted the read cursor only, but
-- the project's default privileges also hand `authenticated` every column,
-- and the "own row" update policy would then let a former member reopen
-- their window (left_at) or widen it (joined_at). Members write their row
-- through the functions below; directly, only the read cursor and the
-- self-delete old clients use to leave.
revoke insert, update on table public.dm_group_members from anon, authenticated;
grant update (last_read_at) on table public.dm_group_members to authenticated;

update public.dm_group_members m
set joined_at = g.created_at
from public.dm_groups g
where g.id = m.group_id
  and m.joined_at > g.created_at;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Active membership. Same signature as 0046, so every caller follows.
create or replace function private.is_dm_group_member(p_group uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.dm_group_members m
    where m.group_id = p_group
      and m.profile_id = p_profile
      and m.left_at is null
  );
$$;

-- Whether [p_profile] was in [p_group] at [p_at]: the reading window.
create or replace function private.dm_group_reads(p_group uuid, p_profile uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.dm_group_members m
    where m.group_id = p_group
      and m.profile_id = p_profile
      and p_at >= m.joined_at
      and (m.left_at is null or p_at <= m.left_at)
  );
$$;

revoke all on function private.dm_group_reads(uuid, uuid, timestamptz) from public, anon;
grant execute on function private.dm_group_reads(uuid, uuid, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- Read policies
-- ---------------------------------------------------------------------------

-- Active members see who is in the group now; everyone sees their own row
-- (a former member needs it to know their window).
drop policy if exists "Members read group membership" on public.dm_group_members;
create policy "Members read group membership"
  on public.dm_group_members for select
  using (
    profile_id = (select auth.uid())
    or (left_at is null and private.is_dm_group_member(group_id, (select auth.uid())))
  );

drop policy if exists "Members read group messages" on public.dm_group_messages;
create policy "Members read group messages"
  on public.dm_group_messages for select
  using (
    private.dm_group_reads(group_id, (select auth.uid()), created_at)
    and not exists (
      select 1 from public.dm_message_hides h
      where h.group_message_id = dm_group_messages.id
        and h.profile_id = (select auth.uid())
    )
  );

-- Reactions follow the message they sit on.
drop policy if exists "Members read group reactions" on public.dm_group_message_reactions;
create policy "Members read group reactions"
  on public.dm_group_message_reactions for select
  using (
    exists (
      select 1 from public.dm_group_messages m
      where m.id = dm_group_message_reactions.message_id
        and private.dm_group_reads(m.group_id, (select auth.uid()), m.created_at)
    )
  );

-- ---------------------------------------------------------------------------
-- Media (0154): reading needs a membership row, writing an active one.
-- ---------------------------------------------------------------------------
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
    if v_a >= v_b or p_uid not in (v_a, v_b) or v_owner not in (v_a, v_b) then
      return false;
    end if;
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
    if p_write then
      return private.is_dm_group_member(v_group, p_uid);
    end if;
    return exists (
      select 1 from public.dm_group_members m
      where m.group_id = v_group and m.profile_id = p_uid
    );
  end if;

  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- Calls (20261116100000): a group call rings active members only. start_call
-- invites every row of dm_group_members; this keeps former members out
-- without restating that function.
-- ---------------------------------------------------------------------------
create or replace function private.call_participants_active_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group uuid;
begin
  select c.group_id into v_group
  from public.calls c
  where c.id = new.call_id and c.kind = 'group';
  if v_group is not null and not private.is_dm_group_member(v_group, new.user_id) then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function private.call_participants_active_only() from public, anon, authenticated;

drop trigger if exists call_participants_active_only on public.call_participants;
create trigger call_participants_active_only
  before insert on public.call_participants
  for each row execute procedure private.call_participants_active_only();

-- ---------------------------------------------------------------------------
-- manage_dm_group: any active member; removing keeps the row.
-- ---------------------------------------------------------------------------
create or replace function private.manage_dm_group(
  p_group uuid, p_title text, p_add uuid[], p_remove uuid[]
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_member uuid;
  v_size integer;
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- Serialize edits so concurrent additions cannot exceed the member cap.
  perform 1 from public.dm_groups where id = p_group for update;
  if not found or not private.is_dm_group_member(p_group, v_uid) then
    raise exception 'member_required' using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then
    raise exception 'invalid_title';
  end if;
  -- Leaving is its own action (leave_dm_group), with its own confirmation.
  if v_uid = any(coalesce(p_remove, '{}')) or v_uid = any(coalesce(p_add, '{}')) then
    raise exception 'cannot_manage_self';
  end if;
  if exists (select 1 from unnest(coalesce(p_add, '{}')) a where a = any(coalesce(p_remove, '{}'))) then
    raise exception 'conflicting_members';
  end if;
  foreach v_member in array coalesce(p_add, '{}') loop
    if v_member is null or not exists (
      select 1 from public.profile_friends f
      where v_uid in (f.profile_a, f.profile_b) and v_member in (f.profile_a, f.profile_b)
    ) then raise exception 'not_a_friend'; end if;
  end loop;

  update public.dm_group_members
  set left_at = now(), removed_by = v_uid
  where group_id = p_group
    and profile_id = any(coalesce(p_remove, '{}'))
    and left_at is null;
  delete from public.dm_group_event_attendees a using public.dm_group_events e
  where a.event_id = e.id and e.group_id = p_group and a.profile_id = any(coalesce(p_remove, '{}'));

  -- New members, and former members starting a new window.
  insert into public.dm_group_members (group_id, profile_id, added_by)
    select p_group, m, v_uid from unnest(coalesce(p_add, '{}')) m
    on conflict (group_id, profile_id) do update
      set joined_at = now(), left_at = null, removed_by = null,
          added_by = excluded.added_by, last_read_at = null
      where public.dm_group_members.left_at is not null;

  select count(*) into v_size from public.dm_group_members
  where group_id = p_group and left_at is null;
  if v_size > 12 then raise exception 'too_many_members'; end if;
  update public.dm_groups set title = btrim(p_title)
  where id = p_group and title is distinct from btrim(p_title);
end;
$$;

-- ---------------------------------------------------------------------------
-- leave_dm_group: close my own window, keep my history.
-- ---------------------------------------------------------------------------
create or replace function private.leave_dm_group(p_group uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  update public.dm_group_members
  set left_at = now(), removed_by = null, last_read_at = now()
  where group_id = p_group and profile_id = v_uid and left_at is null;
  if not found then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  delete from public.dm_group_event_attendees a using public.dm_group_events e
  where a.event_id = e.id and e.group_id = p_group and a.profile_id = v_uid;
end;
$$;
revoke all on function private.leave_dm_group(uuid) from public, anon;
grant execute on function private.leave_dm_group(uuid) to authenticated;

create or replace function public.leave_dm_group(p_group uuid)
returns void language sql security invoker set search_path = '' as $$
  select private.leave_dm_group(p_group);
$$;
revoke all on function public.leave_dm_group(uuid) from public, anon;
grant execute on function public.leave_dm_group(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: a member's own row, so a removal reaches the person removed.
-- The select policy above scopes what each subscriber receives.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_group_members'
  ) then
    alter publication supabase_realtime add table public.dm_group_members;
  end if;
end $$;
