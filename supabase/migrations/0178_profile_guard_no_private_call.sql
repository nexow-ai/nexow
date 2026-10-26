-- 0176's profiles_guard_official broke every profile write made by a signed-in user.
--
-- The guard is SECURITY INVOKER on purpose (it reads `current_user`), so it runs as
-- `authenticated`, which holds no USAGE on schema `private` (revoked from public since
-- 0043). Its call to private.is_reserved_official_username() therefore failed with
-- "permission denied for schema private" (42501) on every insert or update of
-- public.profiles: claiming a username after a provider sign-up, editing a profile.
--
-- Same guard, with the reserved-handle check inlined so the trigger body touches no
-- object in `private`. Keep the list in step with private.is_reserved_official_username
-- (still used by the SECURITY DEFINER username_available).

create or replace function private.guard_profile_official()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_trusted boolean := current_user in ('postgres', 'service_role', 'supabase_admin');
begin
  if tg_op = 'INSERT' then
    if new.is_official and not v_trusted then
      raise exception 'is_official_is_managed' using errcode = '42501';
    end if;
  elsif new.is_official is distinct from old.is_official and not v_trusted then
    raise exception 'is_official_is_managed' using errcode = '42501';
  end if;

  if new.username is not null
     and not new.is_official
     and lower(btrim(new.username)) in (
       'nexow', 'nexowai', 'nexow_ai', 'nexow_official', 'nexowofficial', 'official_nexow',
       'nexow_bot', 'nexowbot', 'nexow_team', 'nexowteam', 'nexow_support', 'nexowsupport',
       'nexow_app', 'nexowapp', 'nexow_hq', 'nexowhq', 'nexow_help', 'nexowhelp', 'the_nexow',
       'thenexow', 'nexow_admin', 'nexowadmin'
     )
     and (tg_op = 'INSERT' or new.username is distinct from old.username) then
    raise exception 'username_reserved' using errcode = '23514';
  end if;
  return new;
end;
$$;
