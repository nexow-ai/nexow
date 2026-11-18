-- Run with psql -v ON_ERROR_STOP=1 in an empty disposable database.
-- Existing cluster roles: anon, authenticated, service_role (as in Supabase).
-- A widget's store read must touch that widget's rows only, and the second
-- factor must be checked once per statement, without changing what it allows.
begin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claim.role',true),'') $$;
create table auth.mfa_factors(user_id uuid, status text);
create schema private;
grant usage on schema private to authenticated, service_role;
create table public.mfa_calls(n int);
create table public.user_docs(
  user_id uuid not null, collection text not null, doc_id text collate "en_US" not null,
  data jsonb, deleted boolean not null default false, updated_at timestamptz not null default now(),
  primary key (user_id, collection, doc_id));
create table public.dm_reads(user_id uuid primary key);
-- As 0101 wrote it, with a counter to see how often it runs.
create function public.session_meets_mfa() returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into public.mfa_calls values (1);
  if exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified')
  then return coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2';
  else return true;
  end if;
end $$;
alter table public.user_docs enable row level security;
alter table public.dm_reads enable row level security;
create policy own on public.user_docs for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Second factor required" on public.user_docs as restrictive to authenticated using (public.session_meets_mfa()) with check (public.session_meets_mfa());
create policy own on public.dm_reads for select to authenticated using ((select auth.uid()) = user_id);
create policy "Second factor required" on public.dm_reads as restrictive for select to authenticated using (public.session_meets_mfa());
grant usage on schema auth to authenticated;
grant usage on schema auth to service_role;
grant execute on function auth.uid(), auth.jwt(), auth.role() to authenticated, service_role;
grant select, insert, update, delete on public.user_docs to authenticated;
grant select on public.dm_reads to authenticated;
insert into public.user_docs(user_id, collection, doc_id, data, deleted)
select '00000000-0000-4000-8000-000000000001', 'widget-data',
  case when i % 100 = 0 then 'wanted-widget:' else 'other-widget-' || (i % 50) || ':' end || 'key-' || i,
  jsonb_build_object('key', 'key-' || i, 'value', repeat(md5(i::text), 20)), i % 3 = 0
from generate_series(1, 30000) i;
insert into public.user_docs(user_id, collection, doc_id) values ('00000000-0000-4000-8000-000000000002', 'widget-data', 'wanted-widget:theirs');
\ir ../../supabase/migrations/20261117210000_user_docs_prefix_read.sql
analyze public.user_docs;
do $$
declare q text; c text;
begin
  for q, c in select pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid) from pg_policy where polname = 'Second factor required' loop
    if q !~* '^\(\s*select' or (c is not null and c !~* '^\(\s*select') then raise exception 'policy not wrapped: % / %', q, c; end if;
  end loop;
  if (select count(*) from pg_policy where polname = 'Second factor required' and polwithcheck is null) <> 1 then raise exception 'read-only policy gained a check'; end if;
  if exists (select 1 from pg_policy where polname = 'Second factor required' and polpermissive) then raise exception 'policy no longer restrictive'; end if;
end $$;
-- The read itself: an index range in byte order, nothing filtered away.
do $$
declare plan text;
begin
  execute $q$explain (analyze, format json)
    select d.doc_id from public.user_docs d
    where d.user_id = '00000000-0000-4000-8000-000000000001' and d.collection = 'widget-data'
      and d.doc_id ~>=~ 'wanted-widget:' and d.doc_id ~<~ ('wanted-widget:' || chr(1114111))
    order by d.doc_id using ~<~ limit 1000$q$ into plan;
  if plan not like '%user_docs_doc_id_prefix_idx%' then raise exception 'prefix index unused: %', plan; end if;
  if plan ~ '"Rows Removed by Filter": [1-9]' or plan like '%"Sort"%' then raise exception 'walks or sorts unrelated rows: %', plan; end if;
end $$;
set role authenticated;
set request.jwt.claim.role = 'authenticated';
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$
declare n int; last text; seen int := 0; page int;
begin
  select count(*) into n from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:');
  if n <> 300 then raise exception 'prefix read returned % rows', n; end if;
  if exists (select 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:') where doc_id not like 'wanted-widget:%') then raise exception 'row outside the prefix'; end if;
  select count(*) into n from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:', null, 1000, true);
  if n <> 200 then raise exception 'live-only read returned % rows', n; end if;
  -- Pages of 70 walk every row exactly once and end on an empty page.
  loop
    select count(*), max(doc_id collate "C") into page, last from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:', last, 70);
    exit when page = 0;
    seen := seen + page;
  end loop;
  if seen <> 300 then raise exception 'pagination saw % rows', seen; end if;
  -- A prefix is literal: no wildcard, and never the whole collection.
  if exists (select 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget%')) then raise exception 'wildcard honoured'; end if;
  if exists (select 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', '')) then raise exception 'empty prefix read the collection'; end if;
  -- Somebody else's rows stay theirs.
  if exists (select 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000002', 'widget-data', 'wanted-widget:')) then raise exception 'read another account'; end if;
end $$;
reset role;
do $$ begin
  if (select count(*) from public.mfa_calls) > 50 then raise exception 'second factor checked % times', (select count(*) from public.mfa_calls); end if;
end $$;
set role service_role;
set request.jwt.claim.role = 'service_role';
set request.jwt.claim.sub = '';
do $$ begin
  if (select count(*) from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000002', 'widget-data', 'wanted-widget:')) <> 1 then raise exception 'service role cannot read for an account'; end if;
end $$;
reset role;
set role anon;
do $$ begin
  perform 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:');
  raise exception 'anon can call the prefix read';
exception when insufficient_privilege then null;
end $$;
reset role;
set request.jwt.claim.role = 'authenticated';
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
-- What the gate allows is unchanged: a verified factor still needs aal2.
insert into auth.mfa_factors values ('00000000-0000-4000-8000-000000000001', 'verified');
set role authenticated;
do $$ begin
  if exists (select 1 from public.user_docs) then raise exception 'aal1 session read docs'; end if;
  if exists (select 1 from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:')) then raise exception 'aal1 session read docs through the prefix read'; end if;
  begin
    insert into public.user_docs(user_id, collection, doc_id) values ('00000000-0000-4000-8000-000000000001', 'widget', 'x');
    raise exception 'aal1 session wrote a doc';
  exception when insufficient_privilege then null;
  end;
end $$;
set request.jwt.claims = '{"aal":"aal2"}';
do $$ begin
  if (select count(*) from public.user_docs) <> 30000 then raise exception 'aal2 session lost its docs or saw another account'; end if;
  if (select count(*) from public.user_docs_by_prefix('00000000-0000-4000-8000-000000000001', 'widget-data', 'wanted-widget:')) <> 300 then raise exception 'aal2 session lost the prefix read'; end if;
  insert into public.user_docs(user_id, collection, doc_id) values ('00000000-0000-4000-8000-000000000001', 'widget', 'x');
end $$;
reset role;
rollback;
