-- Two safety nets for the workspace layout: a bounded revision history, and a
-- server-side refusal to replace a populated layout with an empty one.
--
-- The layout is one whole-blob row per user behind a compare-and-set
-- (push_workspace_layout, 0062). The CAS makes CONCURRENT pushes safe, but it cannot
-- protect against a client that legitimately holds the current rev and pushes
-- something destructive — an empty tree after a local bug, a stale mirror after a
-- botched restore, a torn read. Before this migration the previous blob was simply
-- gone, and "I lost my whole dashboard" had no recovery path at all.
--
-- Both guards live in the DATABASE on purpose: they protect every client, including
-- old bundles still cached in a browser and any future writer, without depending on
-- client-side discipline.

-- ---------------------------------------------------------------------------------
-- 1. Bounded history of replaced revisions
-- ---------------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------------
-- 2. An empty layout may never replace a populated one
-- ---------------------------------------------------------------------------------
--
-- A zero-workspace layout is NEVER something the app legitimately produces:
-- createDefaultState() always builds two workspaces, normalize() guarantees every
-- workspace keeps at least one screen, and removeWorkspace() refuses to delete the
-- last one. So an incoming `workspaces: []` (or a malformed blob with no workspaces
-- array at all) is by definition corruption, a torn read, or a bug — never intent.
--
-- Refusing it is reported as an ordinary CAS loss (`won = false`) with the current
-- row handed back, which is a path every client already implements: the caller
-- adopts the authoritative layout, so the device that tried to publish the empty
-- tree HEALS itself instead of destroying the account's canvas.
--
-- Inserts are deliberately not guarded: with no existing row there is nothing to
-- lose, and `on conflict do nothing` already protects a row that appeared mid-race.

create or replace function public.push_workspace_layout(
  p_layout   jsonb,
  p_expected_rev bigint,
  p_origin   text default null
)
returns table (layout jsonb, rev bigint, origin text, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_rev bigint;
  v_incoming_ws int := 0;
  v_existing_ws int := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- Fresh row: insert, but tolerate a concurrent insert winning the race.
  if p_expected_rev <= 0 then
    insert into public.workspace_layouts (user_id, layout, rev, origin, updated_at)
    values (v_uid, p_layout, 1, p_origin, now())
    on conflict (user_id) do nothing;

    if found then
      return query select p_layout, 1::bigint, p_origin, true;
      return;
    end if;
    -- Somebody else got there first — report their row as authoritative.
    return query
      select w.layout, w.rev, w.origin, false
      from public.workspace_layouts w
      where w.user_id = v_uid;
    return;
  end if;

  -- The destructive-write guard. A malformed blob counts as empty (0), which is the
  -- safe direction: we refuse rather than store something no client can read.
  if jsonb_typeof(p_layout -> 'workspaces') = 'array' then
    v_incoming_ws := jsonb_array_length(p_layout -> 'workspaces');
  end if;

  if v_incoming_ws = 0 then
    select case
             when jsonb_typeof(w.layout -> 'workspaces') = 'array'
               then jsonb_array_length(w.layout -> 'workspaces')
             else 0
           end
      into v_existing_ws
      from public.workspace_layouts w
     where w.user_id = v_uid;

    if coalesce(v_existing_ws, 0) > 0 then
      raise warning 'push_workspace_layout: refused an empty layout over % workspace(s) (origin %)',
        v_existing_ws, coalesce(p_origin, 'unknown');
      -- Reported as a lost CAS: the caller adopts the row below and self-heals.
      return query
        select w.layout, w.rev, w.origin, false
        from public.workspace_layouts w
        where w.user_id = v_uid;
      return;
    end if;
  end if;

  -- The compare-and-set. A single statement, so two concurrent callers serialize on the
  -- row lock and the second sees the first's rev — it cannot silently overwrite.
  update public.workspace_layouts w
     set layout = p_layout,
         rev = w.rev + 1,
         origin = p_origin,
         updated_at = now()
   where w.user_id = v_uid
     and w.rev = p_expected_rev
  returning w.rev into v_rev;

  if v_rev is not null then
    return query select p_layout, v_rev, p_origin, true;
    return;
  end if;

  -- Lost (or the row vanished): hand back whatever is authoritative now.
  return query
    select w.layout, w.rev, w.origin, false
    from public.workspace_layouts w
    where w.user_id = v_uid;
end $$;

revoke all on function public.push_workspace_layout(jsonb, bigint, text) from public;
grant execute on function public.push_workspace_layout(jsonb, bigint, text) to authenticated;
