-- Confirmation-status lookup for the post-signup waiting room.
--
-- After sign-up (email confirmations on) the browser has no session, so it
-- cannot ask Supabase whether the link was clicked yet. The auth modal's
-- "check your email" step polls server/api/auth/confirmed.post.ts, which calls
-- this narrow SECURITY DEFINER function — it returns a single boolean, never
-- row data, mirroring email_lookup (0003).
--
-- Callable ONLY by the service_role; the browser never holds the service key.
-- The Nitro guard rate-limits the calling route (scope: 'auth').

create or replace function public.email_confirmed(p_email text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select u.email_confirmed_at is not null
      from auth.users u
      where lower(u.email) = lower(trim(p_email))
      limit 1
    ),
    false
  );
$$;

-- Lock it down: only the server-side service role may execute it.
revoke all on function public.email_confirmed(text) from public;
revoke all on function public.email_confirmed(text) from anon;
revoke all on function public.email_confirmed(text) from authenticated;
grant execute on function public.email_confirmed(text) to service_role;
