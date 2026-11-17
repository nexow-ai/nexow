-- Any member may rename a group. Adding and removing members stays with the
-- creator (private.manage_dm_group); this only ever writes the title.
create or replace function private.rename_dm_group(p_group uuid, p_title text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.session_meets_mfa() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if not private.is_dm_group_member(p_group, v_uid) then
    raise exception 'member_required' using errcode = '42501';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then
    raise exception 'invalid_title';
  end if;
  update public.dm_groups set title = btrim(p_title) where id = p_group;
end;
$$;
revoke all on function private.rename_dm_group(uuid, text) from public, anon;
grant execute on function private.rename_dm_group(uuid, text) to authenticated;

create or replace function public.rename_dm_group(p_group uuid, p_title text)
returns void language sql security invoker set search_path = '' as $$
  select private.rename_dm_group(p_group, p_title);
$$;
revoke all on function public.rename_dm_group(uuid, text) from public, anon;
grant execute on function public.rename_dm_group(uuid, text) to authenticated;
