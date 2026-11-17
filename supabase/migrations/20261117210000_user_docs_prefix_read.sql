-- Stop a widget's store read from walking a whole collection.
--
-- A widget's data lives in user_docs as `<widgetId>:<key>` rows of the
-- 'widget-data' collection (versions likewise in 'widget-version'), and was
-- listed with `doc_id like '<widgetId>:%'`. Two things made that read cost the
-- account's entire collection instead of the one widget's rows: 34k rows and
-- several seconds per call on a busy account, enough to saturate the database
-- (2026-11-17).
--
-- 1. The prefix was a filter applied to every row of (user_id, collection).
--    The primary key cannot serve it (the database collation is not "C"), and
--    no index can while the read goes through row level security: `like` is
--    not leakproof, so the planner refuses to run it ahead of the policies.
--    Hence an index in byte order AND a function that reads through it with
--    the two policies' conditions written out: the caller's own rows, second
--    factor cleared. service_role, which bypasses RLS anyway, may name the
--    account.
--    The index is the one 20261117200000 created in production; repeated
--    here under the same name so either order leaves exactly one.
create index if not exists user_docs_doc_id_prefix_idx
  on public.user_docs (user_id, collection, doc_id text_pattern_ops);

create or replace function private.user_docs_by_prefix(
  p_user uuid, p_collection text, p_prefix text,
  p_after text default null, p_limit integer default 1000, p_live_only boolean default false
)
returns table (collection text, doc_id text, data jsonb, deleted boolean, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select d.collection, d.doc_id, d.data, d.deleted, d.updated_at
  from public.user_docs d
  where d.user_id = p_user
    and d.collection = p_collection
    and p_prefix <> ''
    -- Byte order on both ends, so this is exactly "starts with p_prefix".
    and d.doc_id ~>=~ p_prefix
    and d.doc_id ~<~ (p_prefix || chr(1114111))
    and (p_after is null or d.doc_id ~>~ p_after)
    and (not p_live_only or not d.deleted)
    and (
      coalesce((select auth.role()), '') = 'service_role'
      or (p_user = (select auth.uid()) and (select public.session_meets_mfa()))
    )
  order by d.doc_id using ~<~
  limit least(greatest(coalesce(p_limit, 1000), 1), 1000)
$$;

create or replace function public.user_docs_by_prefix(
  p_user uuid, p_collection text, p_prefix text,
  p_after text default null, p_limit integer default 1000, p_live_only boolean default false
)
returns table (collection text, doc_id text, data jsonb, deleted boolean, updated_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select * from private.user_docs_by_prefix(p_user, p_collection, p_prefix, p_after, p_limit, p_live_only);
$$;

revoke all on function private.user_docs_by_prefix(uuid, text, text, text, integer, boolean) from public, anon;
revoke all on function public.user_docs_by_prefix(uuid, text, text, text, integer, boolean) from public, anon;
grant execute on function private.user_docs_by_prefix(uuid, text, text, text, integer, boolean) to authenticated, service_role;
grant execute on function public.user_docs_by_prefix(uuid, text, text, text, integer, boolean) to authenticated, service_role;

-- 2. "Second factor required" called session_meets_mfa() once per row. STABLE
--    does not make a filter run once per statement (0101 assumed it did); a
--    scalar subquery does: it is planned as an InitPlan and evaluated once.
--    Same predicate, same roles, same commands — only where it is evaluated
--    changes. 20261115120601 already wrote user_notification_preferences this way.
do $$
declare
  p record;
begin
  for p in
    select c.relname, pol.polwithcheck is not null as has_check
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and pol.polname = 'Second factor required'
      and pg_get_expr(pol.polqual, pol.polrelid) ~ '^(public\.)?session_meets_mfa\(\)$'
  loop
    execute format(
      'alter policy "Second factor required" on public.%I using ((select public.session_meets_mfa()))',
      p.relname
    );
    if p.has_check then
      execute format(
        'alter policy "Second factor required" on public.%I with check ((select public.session_meets_mfa()))',
        p.relname
      );
    end if;
  end loop;
end
$$;
