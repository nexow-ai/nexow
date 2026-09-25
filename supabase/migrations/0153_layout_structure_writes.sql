-- Add workspaces and screens, and move a widget between screens, from a client
-- that cannot rewrite the whole canvas.
--
-- Same problem, same answer as 0151 (rename_widget_in_layout,
-- place_widget_on_screen): the canvas lives in ONE blob per account
-- (workspace_layouts.layout), and push_workspace_layout() takes the whole of it.
-- The mobile app does not model the canvas invariants and must not learn them,
-- so it gets narrow writes that each touch one thing, server-side:
--
--   add_workspace_to_layout     one workspace appended, with one empty screen
--   add_screen_to_workspace     one empty screen appended to a workspace
--   move_widget_to_screen       one free box taken off a screen and appended to
--                               another (same workspace or not)
--
-- Shapes mirror the web exactly (app/composables/widgets/useDashboards.ts):
-- createWorkspace → { id, name, dashboards, activeDashboardId }, createDashboard
-- → { id, name, widgets: [] }, default names "Workspace N" / "Screen N".
--
-- A moved box keeps its id, title and size; its position on the target is the
-- one place_widget_on_screen picks (below everything, same gap), for the same
-- reason: a spot this function can be sure of without the web's slot search.
--
-- What is REFUSED rather than guessed at:
--   * a widget inside a group — a member's fractions are relative to its group,
--     and leaving a group is a canvas rule (re-layout, dissolving a pair) that
--     belongs to the web;
--   * a locked screen, either end — the web's lock means no add or remove;
--   * a live-collaboration screen (collabId), either end — its geometry lives in
--     screen_collab_layout, not in this blob.
--
-- Concurrency: the same compare-and-set on rev as push_workspace_layout.
-- security invoker: RLS on workspace_layouts restricts every row to its owner.

create or replace function public.add_workspace_to_layout(
  p_name text default null,
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, workspace_index int, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_count int;
  v_screen_id text := gen_random_uuid()::text;
  v_name text;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select w.layout, w.rev into v_layout, v_rev
  from public.workspace_layouts w
  where w.user_id = v_uid;

  if v_layout is null then
    -- No cloud canvas (privacy mode): nothing to add to. Not an error.
    return query select 0::bigint, -1, true;
    return;
  end if;

  if p_expected_rev > 0 and v_rev <> p_expected_rev then
    return query select v_rev, -1, false;
    return;
  end if;

  v_count := coalesce(jsonb_array_length(v_layout->'workspaces'), 0);
  v_name := coalesce(nullif(btrim(coalesce(p_name, '')), ''), 'Workspace ' || (v_count + 1));

  update public.workspace_layouts w
     set layout = jsonb_set(
           v_layout,
           array['workspaces'],
           coalesce(v_layout->'workspaces', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'id', gen_random_uuid()::text,
             'name', left(v_name, 80),
             'dashboards', jsonb_build_array(jsonb_build_object(
               'id', v_screen_id, 'name', 'Screen 1', 'widgets', '[]'::jsonb
             )),
             'activeDashboardId', v_screen_id
           )),
           true
         ),
         rev = w.rev + 1,
         origin = p_origin,
         updated_at = now()
   where w.user_id = v_uid
     and w.rev = v_rev
  returning w.rev into v_rev;

  if v_rev is null then
    select w.rev into v_rev from public.workspace_layouts w where w.user_id = v_uid;
    return query select coalesce(v_rev, 0::bigint), -1, false;
    return;
  end if;

  return query select v_rev, v_count, true;
end $$;

revoke all on function public.add_workspace_to_layout(text, bigint, text) from public;
grant execute on function public.add_workspace_to_layout(text, bigint, text) to authenticated;

comment on function public.add_workspace_to_layout(text, bigint, text) is
  'Append one workspace (with one empty screen) to the caller''s canvas layout, without rewriting the blob. For the mobile app.';

create or replace function public.add_screen_to_workspace(
  p_workspace_index int,
  p_name text default null,
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, screen_index int, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_ws jsonb;
  v_count int;
  v_name text;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_workspace_index < 0 then
    raise exception 'workspace index must not be negative';
  end if;

  select w.layout, w.rev into v_layout, v_rev
  from public.workspace_layouts w
  where w.user_id = v_uid;

  if v_layout is null then
    return query select 0::bigint, -1, true;
    return;
  end if;

  if p_expected_rev > 0 and v_rev <> p_expected_rev then
    return query select v_rev, -1, false;
    return;
  end if;

  v_ws := v_layout #> array['workspaces', p_workspace_index::text];
  if v_ws is null or jsonb_typeof(v_ws) <> 'object' then
    raise exception 'no workspace %', p_workspace_index;
  end if;

  v_count := coalesce(jsonb_array_length(v_ws->'dashboards'), 0);
  v_name := coalesce(nullif(btrim(coalesce(p_name, '')), ''), 'Screen ' || (v_count + 1));

  update public.workspace_layouts w
     set layout = jsonb_set(
           v_layout,
           array['workspaces', p_workspace_index::text, 'dashboards'],
           coalesce(v_ws->'dashboards', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'id', gen_random_uuid()::text, 'name', left(v_name, 80), 'widgets', '[]'::jsonb
           )),
           true
         ),
         rev = w.rev + 1,
         origin = p_origin,
         updated_at = now()
   where w.user_id = v_uid
     and w.rev = v_rev
  returning w.rev into v_rev;

  if v_rev is null then
    select w.rev into v_rev from public.workspace_layouts w where w.user_id = v_uid;
    return query select coalesce(v_rev, 0::bigint), -1, false;
    return;
  end if;

  return query select v_rev, v_count, true;
end $$;

revoke all on function public.add_screen_to_workspace(int, text, bigint, text) from public;
grant execute on function public.add_screen_to_workspace(int, text, bigint, text) to authenticated;

comment on function public.add_screen_to_workspace(int, text, bigint, text) is
  'Append one empty screen to a workspace of the caller''s canvas layout, without rewriting the blob. For the mobile app.';

create or replace function public.move_widget_to_screen(
  p_widget_id text,
  p_from_workspace int,
  p_from_screen int,
  p_to_workspace int,
  p_to_screen int,
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, moved boolean, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_from_path text[];
  v_to_path text[];
  v_from jsonb;
  v_to jsonb;
  v_box jsonb;
  v_rest jsonb;
  v_to_widgets jsonb;
  v_bottom numeric := 0;
  v_fy numeric;
  v_fh numeric;
  v_next jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if least(p_from_workspace, p_from_screen, p_to_workspace, p_to_screen) < 0 then
    raise exception 'workspace and screen indices must not be negative';
  end if;

  select w.layout, w.rev into v_layout, v_rev
  from public.workspace_layouts w
  where w.user_id = v_uid;

  if v_layout is null then
    return query select 0::bigint, false, true;
    return;
  end if;

  if p_expected_rev > 0 and v_rev <> p_expected_rev then
    return query select v_rev, false, false;
    return;
  end if;

  -- Same screen: nothing to move.
  if p_from_workspace = p_to_workspace and p_from_screen = p_to_screen then
    return query select v_rev, false, true;
    return;
  end if;

  v_from_path := array['workspaces', p_from_workspace::text, 'dashboards', p_from_screen::text];
  v_to_path := array['workspaces', p_to_workspace::text, 'dashboards', p_to_screen::text];
  v_from := v_layout #> v_from_path;
  v_to := v_layout #> v_to_path;
  if v_from is null or jsonb_typeof(v_from) <> 'object' then
    raise exception 'no screen % on workspace %', p_from_screen, p_from_workspace;
  end if;
  if v_to is null or jsonb_typeof(v_to) <> 'object' then
    raise exception 'no screen % on workspace %', p_to_screen, p_to_workspace;
  end if;
  if coalesce((v_from->>'locked')::boolean, false) or coalesce((v_to->>'locked')::boolean, false) then
    raise exception 'screen is locked';
  end if;
  if nullif(v_from->>'collabId', '') is not null or nullif(v_to->>'collabId', '') is not null then
    raise exception 'screen is shared live';
  end if;

  select wg into v_box
  from jsonb_array_elements(coalesce(v_from->'widgets', '[]'::jsonb)) wg
  where wg->>'id' = p_widget_id
  limit 1;

  if v_box is null then
    raise exception 'widget % is not on that screen', p_widget_id;
  end if;
  if v_box->>'groupId' is not null then
    raise exception 'widget is in a group';
  end if;

  select coalesce(jsonb_agg(wg), '[]'::jsonb) into v_rest
  from jsonb_array_elements(coalesce(v_from->'widgets', '[]'::jsonb)) wg
  where wg->>'id' <> p_widget_id;

  v_to_widgets := coalesce(v_to->'widgets', '[]'::jsonb);

  -- Already on the target (a widget may sit on several screens): only the
  -- source copy goes.
  if exists (select 1 from jsonb_array_elements(v_to_widgets) wg where wg->>'id' = p_widget_id) then
    v_next := jsonb_set(v_layout, v_from_path || array['widgets'], v_rest, true);
  else
    -- Lowest edge over free widgets and groups, as place_widget_on_screen does.
    select coalesce(max(bottom), 0) into v_bottom
    from (
      select (wg->>'fy')::numeric + (wg->>'fh')::numeric as bottom
      from jsonb_array_elements(v_to_widgets) wg
      where wg->>'groupId' is null
        and (wg->>'fy') is not null and (wg->>'fh') is not null
      union all
      select (g->>'fy')::numeric + (g->>'fh')::numeric
      from jsonb_array_elements(coalesce(v_to->'groups', '[]'::jsonb)) g
      where (g->>'fy') is not null and (g->>'fh') is not null
    ) edges;

    v_fy := case when v_bottom <= 0 then 0.175 else v_bottom + 0.02 end;
    v_fh := coalesce((v_box->>'fh')::numeric, 0.65);

    -- Keep the box's own size and everything it carries (title, locked, …);
    -- only where it sits changes.
    v_box := v_box || jsonb_build_object('fx', coalesce((v_box->>'fx')::numeric, 0.19), 'fy', v_fy);

    v_next := jsonb_set(v_layout, v_from_path || array['widgets'], v_rest, true);
    v_next := jsonb_set(v_next, v_to_path || array['widgets'], v_to_widgets || jsonb_build_array(v_box), true);
    if v_fy + v_fh > 1 then
      v_next := jsonb_set(v_next, v_to_path || array['allowYScroll'], 'true'::jsonb, true);
    end if;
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

revoke all on function public.move_widget_to_screen(text, int, int, int, int, bigint, text) from public;
grant execute on function public.move_widget_to_screen(text, int, int, int, int, bigint, text) to authenticated;

comment on function public.move_widget_to_screen(text, int, int, int, int, bigint, text) is
  'Move one free widget box from one screen of the caller''s canvas layout to another, without rewriting the blob. For the mobile app.';
