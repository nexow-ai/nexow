-- Bounded server-side history of workspace_layouts revisions.
--
-- The layout is one whole-blob row per user behind a compare-and-set
-- (push_workspace_layout, 0062). The CAS makes CONCURRENT pushes safe, but it cannot
-- protect against a client that legitimately holds the current rev and pushes
-- something destructive — an empty tree after a local bug, a stale mirror after a
-- botched restore. Before this table the previous blob was simply gone, and "I lost
-- my whole dashboard" had no recovery path at all. Keeping the last N outgoing
-- revisions makes every clobber recoverable (by support today, a restore UI later)
-- without changing the write path's semantics.

create table if not exists public.workspace_layout_history (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  rev        bigint not null,
  layout     jsonb not null,
  origin     text,
  written_at timestamptz not null default now(),
  primary key (user_id, rev)
);

comment on table public.workspace_layout_history is
  'Last ~20 replaced workspace_layouts blobs per user, written by trigger on every content-changing update. Recovery insurance, not a sync surface.';

alter table public.workspace_layout_history enable row level security;

-- Owner-only read (a future "restore a previous layout" UI); rows are written ONLY by
-- the trigger below, so no insert/update/delete policies exist on purpose.
drop policy if exists "Users read their own layout history" on public.workspace_layout_history;
create policy "Users read their own layout history"
  on public.workspace_layout_history for select
  using ((select auth.uid()) = user_id);

grant select on table public.workspace_layout_history to authenticated;

-- security definer: the pushing user has no INSERT policy on the history table (and
-- must not — history is append-only from their perspective). The function's owner
-- owns the table, so the trigger writes regardless of the caller's RLS.
create or replace function public.snapshot_workspace_layout()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Snapshot the OUTGOING blob (the one about to be replaced), keyed by its rev.
  insert into public.workspace_layout_history (user_id, rev, layout, origin, written_at)
  values (old.user_id, old.rev, old.layout, old.origin, old.updated_at)
  on conflict (user_id, rev) do nothing;
  -- Bounded: keep the newest 20 revisions per user.
  delete from public.workspace_layout_history h
   where h.user_id = old.user_id
     and h.rev < (
       select min(kept.rev) from (
         select rev from public.workspace_layout_history
          where user_id = old.user_id
          order by rev desc
          limit 20
       ) kept
     );
  return new;
end $$;

revoke all on function public.snapshot_workspace_layout() from public;

drop trigger if exists workspace_layout_history_snapshot on public.workspace_layouts;
create trigger workspace_layout_history_snapshot
  before update on public.workspace_layouts
  for each row
  when (old.layout is distinct from new.layout)
  execute function public.snapshot_workspace_layout();
