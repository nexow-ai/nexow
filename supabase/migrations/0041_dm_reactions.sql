-- Emoji reactions on direct messages.
--
-- Builds on 0025_contacts_messaging (dm_messages). A reaction is one (message,
-- user, emoji) triple; the same user may add several distinct emoji to a message
-- but each emoji at most once. Visibility and write access ride entirely on the
-- participants of the underlying message, so no new permission concept is
-- introduced — if you can read the message you can see its reactions, and you may
-- only add/remove your own on messages you take part in.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

create table if not exists public.dm_message_reactions (
  message_id uuid not null references public.dm_messages(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),

  primary key (message_id, user_id, emoji),
  constraint dm_reaction_emoji_len check (char_length(emoji) between 1 and 16)
);

create index if not exists dm_message_reactions_message_idx
  on public.dm_message_reactions (message_id);

alter table public.dm_message_reactions enable row level security;

-- Read: anyone who participates in the reacted-to message.
drop policy if exists "Participants read reactions" on public.dm_message_reactions;
create policy "Participants read reactions"
  on public.dm_message_reactions for select
  using (
    exists (
      select 1 from public.dm_messages m
      where m.id = message_id
        and (select auth.uid()) in (m.sender_id, m.recipient_id)
    )
  );

-- Insert: only your own reactions, and only on messages you take part in.
drop policy if exists "Users add their own reactions" on public.dm_message_reactions;
create policy "Users add their own reactions"
  on public.dm_message_reactions for insert
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.dm_messages m
      where m.id = message_id
        and (select auth.uid()) in (m.sender_id, m.recipient_id)
    )
  );

-- Delete: only your own reactions.
drop policy if exists "Users remove their own reactions" on public.dm_message_reactions;
create policy "Users remove their own reactions"
  on public.dm_message_reactions for delete
  using ((select auth.uid()) = user_id);

grant select, insert, delete on table public.dm_message_reactions to authenticated;

-- Realtime (idempotent add), mirroring 0025 so reaction changes fan out live.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dm_message_reactions'
  ) then
    alter publication supabase_realtime add table public.dm_message_reactions;
  end if;
end $$;
