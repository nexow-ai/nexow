-- Persisted emoji reactions on profile posts. One row per (post, reactor, emoji);
-- a reactor can add several distinct emojis to a post. Public-read, owner-write,
-- mirroring the likes policies. Counts are aggregated client-side (small N per
-- profile page), so no denormalized counter/trigger here.

create table if not exists public.profile_post_reactions (
  post_id    uuid not null references public.profile_posts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),

  primary key (post_id, profile_id, emoji),
  constraint profile_post_reactions_emoji_len check (char_length(emoji) between 1 and 24)
);

create index if not exists profile_post_reactions_post_idx
  on public.profile_post_reactions (post_id);

alter table public.profile_post_reactions enable row level security;

drop policy if exists "Reactions are viewable by everyone" on public.profile_post_reactions;
create policy "Reactions are viewable by everyone"
  on public.profile_post_reactions for select
  using (true);

drop policy if exists "Users create their own reactions" on public.profile_post_reactions;
create policy "Users create their own reactions"
  on public.profile_post_reactions for insert
  with check ((select auth.uid()) = profile_id);

drop policy if exists "Users delete their own reactions" on public.profile_post_reactions;
create policy "Users delete their own reactions"
  on public.profile_post_reactions for delete
  using ((select auth.uid()) = profile_id);

grant select on table public.profile_post_reactions to anon, authenticated;
grant insert, delete on table public.profile_post_reactions to authenticated;

-- Realtime for reactions (idempotent add).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profile_post_reactions'
  ) then
    alter publication supabase_realtime add table public.profile_post_reactions;
  end if;
end $$;
