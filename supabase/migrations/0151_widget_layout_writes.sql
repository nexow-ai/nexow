-- Name and place a widget from a client that cannot rewrite the whole canvas.
--
-- THE PROBLEM. A widget's name and its position live in exactly one place: its
-- box inside workspace_layouts.layout, a single blob per account. The only way
-- to change either is push_workspace_layout(), which takes the ENTIRE layout —
-- so a client that wants to rename or place ONE widget must read the blob, edit
-- it, and write all of it back, preserving every invariant it contains (groups
-- and their members' relative geometry, collab pointers, hand-arranged flags,
-- board elements, per-screen zoom and scroll).
--
-- The web can do that: it owns those invariants. The mobile app cannot, and
-- should not learn to — a second implementation of the canvas rules is a second
-- implementation that drifts. So today a widget built on a phone keeps the
-- first sentence of its prompt as its name for good, sits on no screen at all,
-- and the app has to tell the user to finish on the web.
--
-- TWO NARROW WRITES INSTEAD. Each touches one thing, server-side:
--
--   rename_widget_in_layout   one leaf string on an existing box
--   place_widget_on_screen    one box appended to a named screen
--
-- Neither reorders, regroups or reshapes anything else, so no invariant they do
-- not understand can be damaged by them.
--
-- ON CHOOSING A POSITION. The web picks the best free slot for a new widget
-- (app/utils/dashboard/layout.ts: a hero box on an empty canvas, then a scale
-- ladder over the free rectangles, then splitting the largest box to make
-- room). That search is the part worth NOT duplicating. This function does not
-- attempt it: it takes the same target size the web aims for and puts the box
-- BELOW everything already on the screen, which cannot overlap anything by
-- construction, growing the canvas downward (allowYScroll) if that lands past
-- the fold. Not the tidiest spot — the right one is one drag away — but it is a
-- position this function can be sure of, from data it fully understands.
--
-- Concurrency: the same compare-and-set as push_workspace_layout, for the same
-- reason. A write that lands between another device's read and its push would
-- otherwise be erased by that push with no trace.

/**
 * Rename one widget's box wherever it sits in the layout.
 *
 * p_expected_rev is the rev the caller believes is current; pass 0 to skip the
 * check when the caller has no rev to offer (a phone that never loaded the
 * blob). Returns the new rev and whether anything changed — `renamed` false
 * means the widget is on no screen, which is not an error: an archived widget
 * is named by its own metadata instead (user_docs 'widget' → meta.title).
 *
 * security invoker: RLS on workspace_layouts already restricts every row to its
 * owner. `set search_path` pins resolution.
 */
create or replace function public.rename_widget_in_layout(
  p_widget_id text,
  p_title text,
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, renamed boolean, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_title text;
  v_next jsonb;
  v_path text[];
  v_found boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- A title is a label on a box, not free storage: bound it the way the UI
  -- does, and refuse the empty string rather than writing a nameless widget.
  v_title := btrim(coalesce(p_title, ''));
  if v_title = '' then
    raise exception 'title must not be empty';
  end if;
  if length(v_title) > 120 then
    v_title := left(v_title, 120);
  end if;

  select w.layout, w.rev into v_layout, v_rev
  from public.workspace_layouts w
  where w.user_id = v_uid;

  if v_layout is null then
    -- No cloud layout at all (a device that has only ever run in privacy mode).
    return query select 0::bigint, false, true;
    return;
  end if;

  if p_expected_rev > 0 and v_rev <> p_expected_rev then
    return query select v_rev, false, false;
    return;
  end if;

  -- jsonb_set cannot address "the widget with this id wherever it is", so the
  -- tree is walked once to collect the PATHS of every box carrying that id, and
  -- each is then set in place.
  v_next := v_layout;

  for v_path in
    select array[
      'workspaces', (ws_i - 1)::text,
      'dashboards', (db_i - 1)::text,
      'widgets', (wg_i - 1)::text,
      'title'
    ]
    from jsonb_array_elements(coalesce(v_layout->'workspaces', '[]'::jsonb))
      with ordinality as a(ws, ws_i),
         jsonb_array_elements(coalesce(a.ws->'dashboards', '[]'::jsonb))
      with ordinality as b(db, db_i),
         jsonb_array_elements(coalesce(b.db->'widgets', '[]'::jsonb))
      with ordinality as c(wg, wg_i)
    where c.wg->>'id' = p_widget_id
  loop
    -- One leaf per match. Nothing else in the blob is read, rebuilt or
    -- reordered, so no invariant this function does not understand can be
    -- damaged by it — which is the whole reason it exists.
    --
    -- The same widget id can legitimately sit on several screens; each box
    -- carries its own title, and all of them are the same widget's name.
    v_next := jsonb_set(v_next, v_path, to_jsonb(v_title), true);
    v_found := true;
  end loop;

  if not v_found then
    return query select v_rev, false, true;
    return;
  end if;

  update public.workspace_layouts w
     set layout = v_next,
         rev = w.rev + 1,
         origin = p_origin,
         updated_at = now()
   where w.user_id = v_uid
     and w.rev = v_rev
  returning w.rev into v_rev;

  if v_rev is null then
    -- Someone else wrote between the read and the update. The caller re-reads;
    -- a rename is cheap to repeat.
    select w.rev into v_rev from public.workspace_layouts w where w.user_id = v_uid;
    return query select coalesce(v_rev, 0::bigint), false, false;
    return;
  end if;

  return query select v_rev, true, true;
end $$;

revoke all on function public.rename_widget_in_layout(text, text, bigint, text) from public;
grant execute on function public.rename_widget_in_layout(text, text, bigint, text) to authenticated;

comment on function public.rename_widget_in_layout(text, text, bigint, text) is
  'Rename one widget''s box in the caller''s canvas layout, without rewriting the blob. For clients that do not model the canvas invariants (the mobile app).';

/**
 * Put a widget on a screen, at the bottom of what is already there.
 *
 * The screen is named by POSITION — the same coordinates the canvas itself uses
 * in its URL (`/?x=<workspace>&y=<screen>`) and the same ones the mobile app
 * already reads out of the layout to group its library. A widget built while
 * looking at screen 1 is placed on screen 1 by passing those indices back.
 *
 * Idempotent: a widget already on that screen is left exactly where it is
 * (`placed` false, `won` true) rather than added twice or moved. The same
 * widget MAY legitimately sit on several screens, so only the target screen is
 * considered.
 *
 * p_expected_rev works as it does in rename_widget_in_layout: 0 skips the check.
 * Returns the new rev, whether a box was added, and whether the write won.
 */
create or replace function public.place_widget_on_screen(
  p_widget_id text,
  p_workspace_index int,
  p_screen_index int,
  p_title text default null,
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, placed boolean, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_screen jsonb;
  v_widgets jsonb;
  v_title text;
  v_bottom numeric := 0;
  v_fy numeric;
  v_next jsonb;
  v_path text[];
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  if p_workspace_index < 0 or p_screen_index < 0 then
    raise exception 'workspace and screen indices must not be negative';
  end if;

  select w.layout, w.rev into v_layout, v_rev
  from public.workspace_layouts w
  where w.user_id = v_uid;

  if v_layout is null then
    -- No cloud layout to place into. Not an error: an account that has only
    -- ever run in privacy mode has no canvas on the server at all.
    return query select 0::bigint, false, true;
    return;
  end if;

  if p_expected_rev > 0 and v_rev <> p_expected_rev then
    return query select v_rev, false, false;
    return;
  end if;

  v_path := array['workspaces', p_workspace_index::text, 'dashboards', p_screen_index::text];
  v_screen := v_layout #> v_path;
  if v_screen is null or jsonb_typeof(v_screen) <> 'object' then
    raise exception 'no screen % on workspace %', p_screen_index, p_workspace_index;
  end if;

  v_widgets := coalesce(v_screen->'widgets', '[]'::jsonb);

  -- Already there: say so and change nothing.
  if exists (
    select 1 from jsonb_array_elements(v_widgets) wg where wg->>'id' = p_widget_id
  ) then
    return query select v_rev, false, true;
    return;
  end if;

  -- The lowest edge on the screen, over FREE widgets and GROUPS only. A group's
  -- members carry fractions relative to their group's content area rather than
  -- to the canvas (see the Widget type), so counting them here would measure
  -- the wrong rectangle entirely.
  select coalesce(max(bottom), 0) into v_bottom
  from (
    select (wg->>'fy')::numeric + (wg->>'fh')::numeric as bottom
    from jsonb_array_elements(v_widgets) wg
    where wg->>'groupId' is null
      and (wg->>'fy') is not null and (wg->>'fh') is not null
    union all
    select (g->>'fy')::numeric + (g->>'fh')::numeric
    from jsonb_array_elements(coalesce(v_screen->'groups', '[]'::jsonb)) g
    where (g->>'fy') is not null and (g->>'fh') is not null
  ) edges;

  -- An empty screen gets the web's centred hero; anything else goes below the
  -- last box, with the same gap the canvas uses between rows.
  v_fy := case when v_bottom <= 0 then 0.175 else v_bottom + 0.02 end;

  v_next := jsonb_set(
    v_layout,
    v_path || array['widgets'],
    v_widgets || jsonb_build_array(jsonb_build_object(
      'id', p_widget_id,
      -- NEW_WIDGET_FRAC in app/utils/dashboard/layout.ts: what a brand-new
      -- widget aims for, kept in step so a box placed here looks like a box
      -- placed there.
      'fx', 0.19,
      'fy', v_fy,
      'fw', 0.62,
      'fh', 0.65,
      'title', coalesce(nullif(btrim(coalesce(p_title, '')), ''), 'Untitled widget')
    )),
    true
  );

  -- Past the fold: let the screen scroll rather than placing a box nobody can
  -- reach. Per-screen and already part of the shape (Dashboard.allowYScroll).
  if v_fy + 0.65 > 1 then
    v_next := jsonb_set(v_next, v_path || array['allowYScroll'], 'true'::jsonb, true);
  end if;

  update public.workspace_layouts w
     set layout = v_next,
         rev = w.rev + 1,
         origin = p_origin,
         updated_at = now()
   where w.user_id = v_uid
     and w.rev = v_rev
  returning w.rev into v_rev;

  if v_rev is null then
    select w.rev into v_rev from public.workspace_layouts w where w.user_id = v_uid;
    return query select coalesce(v_rev, 0::bigint), false, false;
    return;
  end if;

  return query select v_rev, true, true;
end $$;

revoke all on function public.place_widget_on_screen(text, int, int, text, bigint, text) from public;
grant execute on function public.place_widget_on_screen(text, int, int, text, bigint, text) to authenticated;

comment on function public.place_widget_on_screen(text, int, int, text, bigint, text) is
  'Append a widget''s box to one screen of the caller''s canvas, below everything already on it, without rewriting the layout blob. For clients that do not model the canvas invariants (the mobile app). It does NOT reproduce the web''s free-slot search: the position is one that cannot overlap, not the tidiest one.';
