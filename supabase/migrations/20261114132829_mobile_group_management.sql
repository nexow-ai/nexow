-- Group management preserves the existing creator/friend/12-member contract.
-- Privileged logic lives outside the exposed API schema; the public wrapper
-- runs as the caller and grants no direct table writes.
create or replace function private.manage_dm_group(
  p_group uuid, p_title text, p_add uuid[], p_remove uuid[]
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_creator uuid;
  v_member uuid;
  v_size integer;
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- Serialize edits so concurrent additions cannot exceed the member cap.
  select creator_id into v_creator from public.dm_groups where id = p_group for update;
  if v_creator is distinct from v_uid or not private.is_dm_group_member(p_group, v_uid) then
    raise exception 'creator_required' using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then
    raise exception 'invalid_title';
  end if;
  if v_uid = any(coalesce(p_remove, '{}')) then
    raise exception 'cannot_remove_creator';
  end if;
  if exists (select 1 from unnest(coalesce(p_add, '{}')) a where a = any(coalesce(p_remove, '{}'))) then
    raise exception 'conflicting_members';
  end if;
  foreach v_member in array coalesce(p_add, '{}') loop
    if v_member is null or (v_member <> v_uid and not exists (
      select 1 from public.profile_friends f
      where v_uid in (f.profile_a, f.profile_b) and v_member in (f.profile_a, f.profile_b)
    )) then raise exception 'not_a_friend'; end if;
  end loop;
  delete from public.dm_group_members where group_id = p_group and profile_id = any(coalesce(p_remove, '{}'));
  delete from public.dm_group_event_attendees a using public.dm_group_events e
  where a.event_id = e.id and e.group_id = p_group and a.profile_id = any(coalesce(p_remove, '{}'));
  insert into public.dm_group_members (group_id, profile_id, added_by)
    select p_group, m, v_uid from unnest(coalesce(p_add, '{}')) m
    on conflict (group_id, profile_id) do nothing;
  select count(*) into v_size from public.dm_group_members where group_id = p_group;
  if v_size > 12 then raise exception 'too_many_members'; end if;
  update public.dm_groups set title = btrim(p_title) where id = p_group;
end;
$$;
revoke all on function private.manage_dm_group(uuid, text, uuid[], uuid[]) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.manage_dm_group(uuid, text, uuid[], uuid[]) to authenticated;

create or replace function public.manage_dm_group(
  p_group uuid, p_title text, p_add uuid[] default '{}', p_remove uuid[] default '{}'
) returns void language sql security invoker set search_path = '' as $$
  select private.manage_dm_group(p_group, p_title, p_add, p_remove);
$$;
revoke all on function public.manage_dm_group(uuid, text, uuid[], uuid[]) from public, anon;
grant execute on function public.manage_dm_group(uuid, text, uuid[], uuid[]) to authenticated;
