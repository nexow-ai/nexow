-- ---------------------------------------------------------------------------------
-- 0194 — file every widget already in the marketplace into the registry (0193).
--
-- New releases are ingested by 0193's trigger as they are published. This runs the same
-- ingest over the ones published before it existed, oldest first, so a fork published
-- after its parent finds the parent's commits already there and is filed under the
-- original widget's tree (and any fork that arrives before its parent is verified and
-- re-rooted the moment the parent's commits land — private.widget_repo_verify_waiting).
--
-- Idempotent: commits, bodies and chat turns are keyed, a repo is never taken from its
-- owner, and re-running only re-counts. Each asset is ingested in its own exception
-- block, so one malformed historical payload skips that listing and nothing else.
-- ---------------------------------------------------------------------------------

do $$
declare
  v_id uuid;
  v_done integer := 0;
  v_skipped integer := 0;
begin
  for v_id in
    select a.id
      from public.marketplace_assets a
     where a.kind = 'widget'
     order by a.published_at asc, a.id asc
  loop
    begin
      perform private.widget_repo_ingest_asset(v_id);
      v_done := v_done + 1;
    exception when others then
      v_skipped := v_skipped + 1;
      raise warning 'widget registry backfill skipped %: %', v_id, sqlerrm;
    end;
  end loop;
  raise notice 'widget registry backfill: % ingested, % skipped', v_done, v_skipped;
end;
$$;
