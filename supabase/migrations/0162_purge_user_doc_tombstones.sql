-- Purge old user_docs tombstones.
--
-- A delete is a TOMBSTONE (deleted = true, data = null), not a row delete, so that a device
-- that was offline learns of the delete when it catches up from its updated_at watermark.
-- Nothing ever removed them, so a long-lived account carries one dead row per doc it ever
-- deleted: on the account that prompted this, 62,826 of 75,469 rows, nearly all pruned
-- ctx.store samples. Boot and every delta pull scale with those rows, and they only grow.
--
-- A tombstone has no job once every device that could still need it has either caught up
-- or can no longer catch up by watermark. The web app discards its device snapshot after 7
-- days and then does a full live-only pull, which never reads a tombstone — so the function
-- below refuses any retention under that 7-day floor, and the scheduled task asks for 30
-- days. A device offline for longer than the retention and resuming from an old watermark
-- could keep a doc that was deleted meanwhile; that is the trade, and why the window is
-- long.
--
-- Service role only: it deletes across all accounts, and it is called by the scheduled
-- `docs:purge` task, never by a client. Bounded per call (p_limit) so one run never holds
-- a long lock; the task loops until a call returns less than the limit.

-- The purge finds old tombstones by age. Without this it would scan the whole table every
-- run. Plain `create index` (CONCURRENTLY cannot run in a migration transaction): it takes a
-- brief write lock on user_docs while it builds, so apply it in a quiet moment.
create index if not exists user_docs_tombstone_updated_idx
  on public.user_docs (updated_at)
  where deleted;

create or replace function public.purge_user_doc_tombstones(
  p_older_than interval default interval '30 days',
  p_limit integer default 5000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_older_than < interval '7 days' then
    raise exception 'tombstone retention must be at least 7 days (got %)', p_older_than;
  end if;
  if p_limit < 1 or p_limit > 50000 then
    raise exception 'p_limit must be between 1 and 50000 (got %)', p_limit;
  end if;

  -- skip locked: a tombstone a writer is touching right now is simply left for next time.
  with doomed as (
    select user_id, collection, doc_id
    from public.user_docs
    where deleted and updated_at < now() - p_older_than
    order by updated_at
    limit p_limit
    for update skip locked
  )
  delete from public.user_docs d
  using doomed
  where d.user_id = doomed.user_id
    and d.collection = doomed.collection
    and d.doc_id = doomed.doc_id
    and d.deleted;  -- re-checked: never delete a row that came back to life meanwhile

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.purge_user_doc_tombstones(interval, integer) from public, anon, authenticated;
grant execute on function public.purge_user_doc_tombstones(interval, integer) to service_role;
