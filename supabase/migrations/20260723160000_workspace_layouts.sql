-- Dedicated workspace-layout persistence: one jsonb row per user, written
-- DIRECTLY by the client (debounced) and streamed back over Realtime.
--
-- This replaces the layout's ride on the generic user_docs channel, which went
-- through a patched Storage.setItem → shred → outbox chain whose silent death
-- could strand a user's workspace in memory only. The dedicated row makes the
-- write path explicit and its failures observable; localStorage keeps only a
-- warm-boot cache of this row. `rev` is a client-bumped monotonic counter used
-- to drop realtime echoes of a tab's own writes.

create table if not exists public.workspace_layouts (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  layout     jsonb not null,
  rev        bigint not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.workspace_layouts enable row level security;

drop policy if exists "Users read their own layout" on public.workspace_layouts;
create policy "Users read their own layout"
  on public.workspace_layouts for select
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert their own layout" on public.workspace_layouts;
create policy "Users insert their own layout"
  on public.workspace_layouts for insert
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update their own layout" on public.workspace_layouts;
create policy "Users update their own layout"
  on public.workspace_layouts for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete their own layout" on public.workspace_layouts;
create policy "Users delete their own layout"
  on public.workspace_layouts for delete
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.workspace_layouts to authenticated;

-- Realtime for cross-tab / cross-device adoption (idempotent add).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'workspace_layouts'
  ) then
    alter publication supabase_realtime add table public.workspace_layouts;
  end if;
end $$;
