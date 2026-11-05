-- A shared calendar in every group DM: each member puts their dates on it and
-- says what is happening that day ("Weekend Mallorca, 12–14 Nov").
--
-- WHAT THIS ADDS.
--
--   * dm_group_events: one row per event, owned by the member who added it.
--     Dates are always stored as calendar days (starts_on / ends_on,
--     inclusive), so a month view indexes them without a timezone. An event
--     with hours also carries starts_at / ends_at (timestamptz); clients show
--     those in the reader's own timezone.
--
--   * dm_group_event_attendees: "I'm in" on someone's event — one row per
--     (event, member). Optional for clients; harmless when unused.
--
--   * create_dm_group_event: the only way in. It checks membership, writes the
--     event and, unless told not to, posts one line in the thread on the
--     creator's behalf so the group sees it. That line is a marked body:
--
--         📅 <title>
--         #event:<event id>:<starts_on>:<ends_on>
--
--     Clients that know the mark paint a card that opens the calendar on that
--     day; older clients show the two lines as text, which still reads. The
--     group preview says "📅 <title>", never the mark.
--
-- ACCESS. Members read a group's events (private.is_dm_group_member, 0046);
-- a member updates or deletes only their own; inserts go through the RPC.
-- The second-factor rule of the other DM tables (0101) applies here too.

create table if not exists public.dm_group_events (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.dm_groups(id) on delete cascade,
  creator_id  uuid not null references public.profiles(id) on delete cascade,
  title       text not null,
  note        text,
  all_day     boolean not null default true,
  starts_on   date not null,
  ends_on     date not null,
  starts_at   timestamptz,
  ends_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint dm_group_events_title_len check (char_length(btrim(title)) between 1 and 120),
  constraint dm_group_events_note_len check (note is null or char_length(note) <= 1000),
  constraint dm_group_events_days check (ends_on >= starts_on),
  constraint dm_group_events_span check (ends_on - starts_on <= 366),
  constraint dm_group_events_hours check (
    all_day
    or (starts_at is not null and ends_at is not null and ends_at >= starts_at)
  )
);

create index if not exists dm_group_events_group_days_idx
  on public.dm_group_events (group_id, starts_on, ends_on);
create index if not exists dm_group_events_creator_idx
  on public.dm_group_events (creator_id);

create table if not exists public.dm_group_event_attendees (
  event_id   uuid not null references public.dm_group_events(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),

  primary key (event_id, profile_id)
);

create index if not exists dm_group_event_attendees_profile_idx
  on public.dm_group_event_attendees (profile_id);

-- Keep updated_at honest on every edit.
create or replace function private.touch_dm_group_event()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  -- The group and the owner never move.
  new.group_id := old.group_id;
  new.creator_id := old.creator_id;
  new.created_at := old.created_at;
  return new;
end;
$$;

drop trigger if exists dm_group_events_touch on public.dm_group_events;
create trigger dm_group_events_touch
  before update on public.dm_group_events
  for each row execute procedure private.touch_dm_group_event();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.dm_group_events enable row level security;
alter table public.dm_group_event_attendees enable row level security;

drop policy if exists "Members read group events" on public.dm_group_events;
create policy "Members read group events"
  on public.dm_group_events for select
  using (private.is_dm_group_member(group_id, (select auth.uid())));

drop policy if exists "Members edit their own events" on public.dm_group_events;
create policy "Members edit their own events"
  on public.dm_group_events for update
  using (
    (select auth.uid()) = creator_id
    and private.is_dm_group_member(group_id, (select auth.uid()))
  )
  with check (
    (select auth.uid()) = creator_id
    and private.is_dm_group_member(group_id, (select auth.uid()))
  );

drop policy if exists "Members delete their own events" on public.dm_group_events;
create policy "Members delete their own events"
  on public.dm_group_events for delete
  using ((select auth.uid()) = creator_id);

drop policy if exists "Members read event attendance" on public.dm_group_event_attendees;
create policy "Members read event attendance"
  on public.dm_group_event_attendees for select
  using (
    exists (
      select 1 from public.dm_group_events e
      where e.id = event_id
        and private.is_dm_group_member(e.group_id, (select auth.uid()))
    )
  );

drop policy if exists "Members join events" on public.dm_group_event_attendees;
create policy "Members join events"
  on public.dm_group_event_attendees for insert
  with check (
    (select auth.uid()) = profile_id
    and exists (
      select 1 from public.dm_group_events e
      where e.id = event_id
        and private.is_dm_group_member(e.group_id, (select auth.uid()))
    )
  );

drop policy if exists "Members leave events" on public.dm_group_event_attendees;
create policy "Members leave events"
  on public.dm_group_event_attendees for delete
  using ((select auth.uid()) = profile_id);

-- Second factor, as on every other DM table (0101).
drop policy if exists "Second factor required" on public.dm_group_events;
create policy "Second factor required" on public.dm_group_events
  as restrictive
  to authenticated
  using (public.session_meets_mfa())
  with check (public.session_meets_mfa());

drop policy if exists "Second factor required" on public.dm_group_event_attendees;
create policy "Second factor required" on public.dm_group_event_attendees
  as restrictive
  to authenticated
  using (public.session_meets_mfa())
  with check (public.session_meets_mfa());

grant select, delete on table public.dm_group_events to authenticated;
grant update (title, note, all_day, starts_on, ends_on, starts_at, ends_at)
  on table public.dm_group_events to authenticated;
grant select, insert, delete on table public.dm_group_event_attendees to authenticated;

-- This project grants the service role explicitly (see 0177).
grant select, insert, update, delete on table public.dm_group_events to service_role;
grant select, insert, update, delete on table public.dm_group_event_attendees to service_role;

-- ---------------------------------------------------------------------------
-- create_dm_group_event
-- ---------------------------------------------------------------------------
create or replace function public.create_dm_group_event(
  p_group     uuid,
  p_title     text,
  p_starts_on date,
  p_ends_on   date,
  p_all_day   boolean default true,
  p_starts_at timestamptz default null,
  p_ends_at   timestamptz default null,
  p_note      text default null,
  p_announce  boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_id    uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_ends  date := coalesce(p_ends_on, p_starts_on);
  v_body  text;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;
  if not public.session_meets_mfa() then
    raise exception 'second factor required' using errcode = '42501';
  end if;
  if not private.is_dm_group_member(p_group, v_uid) then
    raise exception 'not_a_member';
  end if;
  if char_length(v_title) < 1 then
    raise exception 'title_required';
  end if;
  if p_starts_on is null then
    raise exception 'date_required';
  end if;

  insert into public.dm_group_events (
    group_id, creator_id, title, note, all_day,
    starts_on, ends_on, starts_at, ends_at
  )
  values (
    p_group, v_uid, v_title, v_note, coalesce(p_all_day, true),
    p_starts_on, v_ends,
    case when coalesce(p_all_day, true) then null else p_starts_at end,
    case when coalesce(p_all_day, true) then null else p_ends_at end
  )
  returning id into v_id;

  if coalesce(p_announce, true) then
    v_body := '📅 ' || left(v_title, 120) || E'\n#event:' || v_id::text
      || ':' || to_char(p_starts_on, 'YYYY-MM-DD')
      || ':' || to_char(v_ends, 'YYYY-MM-DD');

    insert into public.dm_group_messages (group_id, sender_id, body)
    values (p_group, v_uid, v_body);

    update public.dm_groups
    set last_message_at = now(),
        last_message_preview = left('📅 ' || v_title, 140),
        last_message_sender_id = v_uid
    where id = p_group;
  end if;

  return v_id;
end;
$$;

revoke all on function public.create_dm_group_event(
  uuid, text, date, date, boolean, timestamptz, timestamptz, text, boolean
) from public, anon;
grant execute on function public.create_dm_group_event(
  uuid, text, date, date, boolean, timestamptz, timestamptz, text, boolean
) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime: the calendar follows other members' changes live.
-- ---------------------------------------------------------------------------
alter table public.dm_group_events replica identity full;
alter table public.dm_group_event_attendees replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_group_events'
  ) then
    alter publication supabase_realtime add table public.dm_group_events;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_group_event_attendees'
  ) then
    alter publication supabase_realtime add table public.dm_group_event_attendees;
  end if;
end $$;
