create or replace function private.create_limited_collab_session(
  p_owner     uuid,
  p_dashboard text,
  p_workspace text,
  p_title     text,
  p_allow_edit boolean,
  p_session_limit integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dashboard text := nullif(btrim(coalesce(p_dashboard, '')), '');
  v_workspace text := nullif(btrim(coalesce(p_workspace, '')), '');
  v_live int;
  v_id uuid;
begin
  if p_owner is null then
    raise exception 'notSignedIn' using errcode = '42501';
  end if;
  if v_dashboard is null or v_workspace is null then
    raise exception 'generic' using errcode = '22023';
  end if;

  if p_session_limit not between 1 and 5 then raise exception 'tooManySessions'; end if;
  perform pg_advisory_xact_lock(hashtextextended('widget-data:'||p_owner::text,0));
  select (select count(*) from public.screen_collab_sessions where owner_id=p_owner and status<>'ended')
    +(select count(*) from public.widget_data_sessions where owner_id=p_owner and active) into v_live;
  if v_live >= p_session_limit then
    raise exception 'tooManySessions' using errcode = '22023';
  end if;

  insert into public.screen_collab_sessions (owner_id, dashboard_id, workspace_id, title, allow_edit)
  values (p_owner, v_dashboard, v_workspace, left(coalesce(p_title, ''), 120), coalesce(p_allow_edit, true))
  returning id into v_id;

  -- The owner is a MEMBER, not an implicit exception. One roster row means one
  -- code path decides what anyone (including them) may do here.
  insert into public.screen_collab_members (session_id, profile_id, role, added_by)
  values (v_id, p_owner, 'owner', p_owner)
  on conflict do nothing;

  return v_id;
exception
  when unique_violation then
    raise exception 'alreadyLive' using errcode = '22023';
end;
$$;
revoke all on function private.create_limited_collab_session(uuid,text,text,text,boolean,integer) from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.create_limited_collab_session(uuid,text,text,text,boolean,integer) to service_role;
create function public.create_limited_collab_session(p_owner uuid,p_dashboard text,p_workspace text,p_title text,p_allow_edit boolean,p_session_limit integer)
returns uuid language sql security invoker set search_path='' as $$
 select private.create_limited_collab_session(p_owner,p_dashboard,p_workspace,p_title,p_allow_edit,p_session_limit);
$$;
revoke all on function public.create_limited_collab_session(uuid,text,text,text,boolean,integer) from public,anon,authenticated;
grant execute on function public.create_limited_collab_session(uuid,text,text,text,boolean,integer) to service_role;
-- Preserve the existing service-only entry point and its hard five-session cap.
create or replace function public.create_collab_session(p_owner uuid,p_dashboard text,p_workspace text,p_title text default '',p_allow_edit boolean default true)
returns uuid language sql security invoker set search_path='' as $$
 select private.create_limited_collab_session(p_owner,p_dashboard,p_workspace,p_title,p_allow_edit,5);
$$;
revoke all on function public.create_collab_session(uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.create_collab_session(uuid,text,text,text,boolean) to service_role;
