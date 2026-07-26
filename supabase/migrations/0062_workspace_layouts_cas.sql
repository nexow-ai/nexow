-- Compare-and-set for the workspace layout, plus a real echo-suppression key.
--
-- THE BUG THIS FIXES. The layout is a single whole-blob row per user, pushed with
-- `rev = <last known> + 1` and no precondition, while the realtime handler dropped any
-- incoming row whose rev was not strictly greater than the local one. Both halves of
-- that are broken together:
--
--   * No precondition. Two devices that both adopted rev N both push rev N+1. The
--     second upsert overwrites the first — the loser's widget boxes are gone from the
--     authoritative row, permanently.
--   * `rev` doubling as the echo filter. The losing device then RECEIVES rev N+1 and
--     discards it as its own echo, because it cannot tell "my write landed" from
--     "someone else's write with the same number". So it keeps its own tree in memory
--     forever and the next local mutation pushes rev N+2 built from that stale blob,
--     deleting the other device's work for good. The two devices diverge silently and
--     permanently, and nobody notices until a reload — when both boot from whichever
--     blob won last.
--
-- The fix is to make the two concerns separate and the write conditional:
--
--   * `origin` identifies the WRITER (device:tab), so a device recognizes its own echo
--     by identity instead of by number. This is the same technique user_docs already
--     uses for the generic doc feed.
--   * push_workspace_layout() performs the update with a `rev = expected` guard inside
--     a single statement, and reports back whether it won. A loser re-reads and merges
--     instead of clobbering.
--
-- `rev` stays monotonic and stays the ordering signal; it simply stops being asked to
-- do a job it cannot do.

alter table public.workspace_layouts
  add column if not exists origin text;

comment on column public.workspace_layouts.origin is
  'Writer device:tab id. Echo suppression — a client ignores realtime rows it wrote itself. NOT a security boundary (RLS already scopes to the owner).';

/**
 * Conditionally replace a user's layout.
 *
 * p_expected_rev is the rev the caller believes is current. The update applies only if
 * that still holds, which makes concurrent pushes safe: exactly one wins. Pass 0 to mean
 * "I believe no row exists yet" — that inserts, and loses harmlessly if one appeared.
 *
 * Returns the row that is now authoritative, plus `won` telling the caller whether it
 * was theirs. A caller that did not win must re-read (the returned layout IS the current
 * one) and re-apply its local change on top rather than pushing again blindly.
 *
 * security invoker: RLS on workspace_layouts already restricts every row to its owner,
 * so this function needs no elevated rights. `set search_path` pins resolution.
 */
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
