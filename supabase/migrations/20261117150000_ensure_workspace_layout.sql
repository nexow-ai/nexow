-- A layout row used to exist only once the WEB had booted for an account: the
-- web seeds its first-run canvas from the browser. Someone who only ever used
-- the mobile app had no row at all — no workspace, no screen to put a widget
-- on. This gives any signed-in client a way to make sure the row is there.
--
-- The seed is the web's own first-run default (createDefaultState): Workspace 1
-- with three empty screens, Workspace 2 with one. An existing row is never
-- touched, so a canvas built on the web always wins, and an account in privacy
-- mode (profiles.storage_mode = 'local') is left without one.
create or replace function public.ensure_workspace_layout(p_origin text default null)
returns table (rev bigint, created boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_rev bigint;
  v_ws1 text := gen_random_uuid()::text;
  v_first text := gen_random_uuid()::text;
  v_other text := gen_random_uuid()::text;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- Privacy mode keeps the canvas on the web device, on purpose: no cloud row.
  if exists (
    select 1 from public.profiles p where p.id = v_uid and p.storage_mode = 'local'
  ) then
    return query select 0::bigint, false;
    return;
  end if;

  insert into public.workspace_layouts as w (user_id, layout, rev, origin)
  values (
    v_uid,
    jsonb_build_object(
      'schemaVersion', 1,
      'activeWorkspaceId', v_ws1,
      'workspaces', jsonb_build_array(
        jsonb_build_object(
          'id', v_ws1,
          'name', 'Workspace 1',
          'activeDashboardId', v_first,
          'dashboards', jsonb_build_array(
            jsonb_build_object('id', v_first, 'name', 'Screen 1', 'widgets', '[]'::jsonb),
            jsonb_build_object('id', gen_random_uuid()::text, 'name', 'Screen 2', 'widgets', '[]'::jsonb),
            jsonb_build_object('id', gen_random_uuid()::text, 'name', 'Screen 3', 'widgets', '[]'::jsonb)
          )
        ),
        jsonb_build_object(
          'id', gen_random_uuid()::text,
          'name', 'Workspace 2',
          'activeDashboardId', v_other,
          'dashboards', jsonb_build_array(
            jsonb_build_object('id', v_other, 'name', 'Screen 1', 'widgets', '[]'::jsonb)
          )
        )
      )
    ),
    1,
    p_origin
  )
  on conflict (user_id) do nothing
  returning w.rev into v_rev;

  if v_rev is not null then
    return query select v_rev, true;
    return;
  end if;

  select w.rev into v_rev from public.workspace_layouts w where w.user_id = v_uid;
  return query select coalesce(v_rev, 0::bigint), false;
end $$;

comment on function public.ensure_workspace_layout(text) is
  'Create the caller''s canvas layout with the first-run default when they have none. Never changes an existing layout; does nothing in privacy mode.';

revoke all on function public.ensure_workspace_layout(text) from public, anon;
grant execute on function public.ensure_workspace_layout(text) to authenticated;
