-- Let the mobile app rearrange the widgets of one screen, the way a phone
-- rearranges the icons of a home screen page.
--
-- THE PROBLEM. The phone shows a screen as a grid of icons, in the order the
-- web's own small-screen layout stacks it: the screen's saved `mobileOrder`
-- first, then every other box in reading order (app/utils/dashboard/layout.ts,
-- orderFlowItems). The web lets a phone browser trade two boxes' slots in that
-- stack (useDashboards.swapMobileOrder) and writes only `mobileOrder`, leaving
-- the desktop canvas its author designed untouched. The app had no way to do
-- the same: its writes are the narrow RPCs of 0151 and 0153, and none of them
-- touches the order.
--
-- ONE NARROW WRITE. set_screen_mobile_order replaces one screen's `mobileOrder`
-- with the ids the caller sends, kept only when they name a box that is on
-- that screen (a free widget, a group, or a board element), in the caller's
-- order, each once. Geometry, groups, titles and every other screen are not
-- read back or rewritten, so no canvas invariant can be damaged by it — the
-- same reason 0151 and 0153 exist.
--
-- Refused like the web refuses: a locked screen, and a live-collaboration
-- screen (collabId), whose geometry lives in its shared_screens row.
--
-- Concurrency: the compare-and-set of push_workspace_layout, as in 0151/0153.

create or replace function public.set_screen_mobile_order(
  p_workspace int,
  p_screen int,
  p_order text[],
  p_expected_rev bigint default 0,
  p_origin text default null
)
returns table (rev bigint, applied boolean, won boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_layout jsonb;
  v_rev bigint;
  v_path text[];
  v_screen jsonb;
  v_order jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if least(p_workspace, p_screen) < 0 then
    raise exception 'workspace and screen indices must not be negative';
  end if;
  if p_order is null or cardinality(p_order) > 500 then
    raise exception 'order must list at most 500 boxes';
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

  v_path := array['workspaces', p_workspace::text, 'dashboards', p_screen::text];
  v_screen := v_layout #> v_path;
  if v_screen is null or jsonb_typeof(v_screen) <> 'object' then
    raise exception 'no screen % on workspace %', p_screen, p_workspace;
  end if;
  if coalesce((v_screen->>'locked')::boolean, false) then
    raise exception 'screen is locked';
  end if;
  if nullif(v_screen->>'collabId', '') is not null then
    raise exception 'screen is shared live';
  end if;

  -- The caller's ids, in its order, first occurrence only, and only those that
  -- name a box this screen stacks: a free widget, a group, a board element.
  select coalesce(jsonb_agg(to_jsonb(id) order by first_at), '[]'::jsonb) into v_order
  from (
    select o.id, min(o.ord) as first_at
    from unnest(p_order) with ordinality as o(id, ord)
    where o.id in (
      select wg->>'id' from jsonb_array_elements(coalesce(v_screen->'widgets', '[]'::jsonb)) wg
      where wg->>'groupId' is null
      union
      select g->>'id' from jsonb_array_elements(coalesce(v_screen->'groups', '[]'::jsonb)) g
      union
      select el->>'id' from jsonb_array_elements(coalesce(v_screen->'boardElements', '[]'::jsonb)) el
    )
    group by o.id
  ) kept;

  if v_order = coalesce(v_screen->'mobileOrder', 'null'::jsonb) then
    return query select v_rev, false, true;
    return;
  end if;

  update public.workspace_layouts w
     set layout = jsonb_set(v_layout, v_path || array['mobileOrder'], v_order, true),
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

revoke all on function public.set_screen_mobile_order(int, int, text[], bigint, text) from public;
grant execute on function public.set_screen_mobile_order(int, int, text[], bigint, text) to authenticated;

comment on function public.set_screen_mobile_order(int, int, text[], bigint, text) is
  'Replace one screen''s mobileOrder (the phone stack order) in the caller''s canvas layout, without rewriting the blob. For the mobile app.';
