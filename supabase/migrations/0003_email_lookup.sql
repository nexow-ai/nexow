-- Email-existence lookup for the "email-first" sign-in flow.
--
-- The UI asks for an email, then branches to login vs. sign-up. Supabase has no
-- public "does this email exist" endpoint (by design, to limit enumeration), so
-- we expose a narrow SECURITY DEFINER function that reads auth.users and returns
-- only { exists, providers } — never any row data.
--
-- It is callable ONLY by the service_role, and is invoked exclusively from the
-- server route server/api/auth/exists.post.ts (rate-limited by the Nitro guard).
-- The browser never has the service key, so it cannot call this directly.

create or replace function public.email_lookup(p_email text)
returns table ("exists" boolean, providers text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user auth.users%rowtype;
begin
  select * into v_user
  from auth.users
  where lower(email) = lower(trim(p_email))
  limit 1;

  if not found then
    return query select false, array[]::text[];
  else
    return query
      select
        true,
        coalesce(
          array(
            select jsonb_array_elements_text(v_user.raw_app_meta_data -> 'providers')
          ),
          array['email']::text[]
        );
  end if;
end;
$$;

-- Lock it down: only the server-side service role may execute it.
revoke all on function public.email_lookup(text) from public;
revoke all on function public.email_lookup(text) from anon;
revoke all on function public.email_lookup(text) from authenticated;
grant execute on function public.email_lookup(text) to service_role;
