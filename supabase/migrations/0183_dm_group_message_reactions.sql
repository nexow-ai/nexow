-- Emoji reactions on group messages.
--
-- The 1:1 thread has had reactions since 0041 (dm_message_reactions); group
-- threads had none, on the web and on mobile. This is the same table for
-- dm_group_messages, with the same shape and the same rules: one (message,
-- user, emoji) triple, several distinct emoji per person, each at most once.
--
-- One difference: the row carries its group_id. dm_message_reactions has no
-- thread column, so a reader subscribes by message ids and resubscribes as
-- the thread grows; here a member subscribes once per open group
-- (group_id=eq.<id>). A trigger fills group_id from the message, so a client
-- cannot file a reaction under another group.
--
-- Access rides on membership (private.is_dm_group_member, 0046) and on the
-- second factor where the account has one (session_meets_mfa, 0101), like the
-- message table it hangs off. A member who leaves stops seeing the group's
-- reactions; their own rows stay until the message goes (cascade).
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

create table if not exists public.dm_group_message_reactions (
  message_id uuid not null references public.dm_group_messages(id) on delete cascade,
  group_id   uuid not null references public.dm_groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),

  primary key (message_id, user_id, emoji),
  constraint dm_group_reaction_emoji_len check (char_length(emoji) between 1 and 16)
);

create index if not exists dm_group_message_reactions_message_idx
  on public.dm_group_message_reactions (message_id);
create index if not exists dm_group_message_reactions_group_idx
  on public.dm_group_message_reactions (group_id);

-- group_id always comes from the message, whatever the client sent.
create or replace function private.dm_group_reaction_fill_group()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select m.group_id into new.group_id
  from public.dm_group_messages m
  where m.id = new.message_id;
  if new.group_id is null then
    raise exception 'message_not_found';
  end if;
  return new;
end;
$$;

drop trigger if exists dm_group_message_reactions_fill_group on public.dm_group_message_reactions;
create trigger dm_group_message_reactions_fill_group
  before insert on public.dm_group_message_reactions
  for each row execute procedure private.dm_group_reaction_fill_group();

alter table public.dm_group_message_reactions enable row level security;

-- Read: members of the group.
drop policy if exists "Members read group reactions" on public.dm_group_message_reactions;
create policy "Members read group reactions"
  on public.dm_group_message_reactions for select
  using (private.is_dm_group_member(group_id, (select auth.uid())));

-- Insert: only your own, only in a group you belong to, and not on a line
-- taken back for everyone (0155).
drop policy if exists "Members add their own group reactions" on public.dm_group_message_reactions;
create policy "Members add their own group reactions"
  on public.dm_group_message_reactions for insert
  with check (
    (select auth.uid()) = user_id
    and private.is_dm_group_member(group_id, (select auth.uid()))
    and exists (
      select 1 from public.dm_group_messages m
      where m.id = message_id
        and m.group_id = dm_group_message_reactions.group_id
        and m.deleted_at is null
    )
  );

-- Delete: only your own.
drop policy if exists "Members remove their own group reactions" on public.dm_group_message_reactions;
create policy "Members remove their own group reactions"
  on public.dm_group_message_reactions for delete
  using ((select auth.uid()) = user_id);

-- The second factor, as on every private-correspondence table (0101).
drop policy if exists "Second factor required" on public.dm_group_message_reactions;
create policy "Second factor required" on public.dm_group_message_reactions
  as restrictive
  to authenticated
  using (public.session_meets_mfa())
  with check (public.session_meets_mfa());

grant select, insert, delete on table public.dm_group_message_reactions to authenticated;
grant select, insert, update, delete on table public.dm_group_message_reactions to service_role;

-- Same write throttle as messages, so a reaction storm can't flood a group.
drop trigger if exists dm_group_message_reactions_rate_guard on public.dm_group_message_reactions;
create trigger dm_group_message_reactions_rate_guard
  before insert on public.dm_group_message_reactions
  for each row execute procedure private.community_rate_guard('user_id', '60', '600');

-- Realtime: members watch one group at a time; deletes need the old row's
-- group_id to reach the right subscribers.
alter table public.dm_group_message_reactions replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_group_message_reactions'
  ) then
    alter publication supabase_realtime add table public.dm_group_message_reactions;
  end if;
end $$;
