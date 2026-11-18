-- Supabase advisor cleanup (security + performance warnings).
-- Idempotent: every block discovers its targets from the catalog.

-- 1. function_search_path_mutable: pin search_path on the flagged functions.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn, n.nspname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
      and (p.proconfig is null or not exists (
        select 1 from unnest(p.proconfig) c where c like 'search_path=%'))
  loop
    execute format('alter function %s set search_path = %s',
      r.fn, case when r.nspname = 'private'
                 then 'private, public, extensions, pg_temp'
                 else 'public, extensions, pg_temp' end);
  end loop;
end $$;

-- 2. auth_rls_initplan: evaluate auth.uid() once per query, not per row.
drop policy if exists "own badge rewards" on public.badge_rewards;
create policy "own badge rewards" on public.badge_rewards
  for select using ((select auth.uid()) = user_id);

-- 3. Trigger and maintenance functions are never meant to be called over
--    /rest/v1/rpc. Triggers run regardless of EXECUTE grants.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and (p.prorettype = 'trigger'::regtype
           or p.proname in ('purge_friend_tags','trim_device_logins','trim_security_events'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.fn);
  end loop;
end $$;
