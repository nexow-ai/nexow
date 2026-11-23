-- Run with psql -v ON_ERROR_STOP=1 in an empty disposable database.
-- Existing cluster roles: anon, authenticated, service_role (as in Supabase).
begin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create table public.profiles(id uuid primary key, username text, display_name text, avatar_url text);
create table public.marketplace_assets(
  id uuid primary key, root_id uuid not null, version int not null default 1, kind text not null default 'widget',
  title text, description text, category text, subcategory text, tags jsonb default '[]', connectors jsonb default '[]',
  media jsonb default '[]', price_usdc numeric default 0, published_at timestamptz default now(),
  author_id uuid, author_username text, payload jsonb, install_count int default 0);
create table public.marketplace_asset_installs(asset_id uuid, installer_id uuid, created_at timestamptz default now(), primary key(asset_id, installer_id));
create table public.widget_templates(slug text primary key, asset_id uuid, root_id uuid, version int default 1, sort int default 0, starter boolean default true, enabled boolean default true);
grant select on public.profiles, public.widget_templates to anon, authenticated;
\ir ../../supabase/migrations/20261122120000_widget_store.sql

-- Official author, two templates. Snake was republished: v1 and v2 share a root.
insert into profiles values
 ('00000000-0000-4000-8000-00000000000a','nexow','Nexow',null),
 ('00000000-0000-4000-8000-000000000001','ana',null,null),
 ('00000000-0000-4000-8000-000000000002','ben',null,null),
 ('00000000-0000-4000-8000-000000000003','cy',null,null);
insert into marketplace_assets(id, root_id, version, title, author_id, payload) values
 ('a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000001',1,'Snake','00000000-0000-4000-8000-00000000000a','{"secret":true}'),
 ('a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000001',2,'Snake','00000000-0000-4000-8000-00000000000a','{"secret":true}'),
 ('b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000001',1,'Tasks','00000000-0000-4000-8000-00000000000a','{}'),
 ('c0000000-0000-4000-8000-000000000001','c0000000-0000-4000-8000-000000000001',1,'Retired','00000000-0000-4000-8000-00000000000a','{}');
insert into widget_templates(slug, asset_id, root_id, version, sort, enabled) values
 ('snake','a0000000-0000-4000-8000-000000000002','a0000000-0000-4000-8000-000000000001',2,1,true),
 ('tasks','b0000000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000001',1,0,true),
 ('retired','c0000000-0000-4000-8000-000000000001','c0000000-0000-4000-8000-000000000001',1,2,false);
-- Ana installed v1, Ben installed v2, and Ana again v2: two people across versions.
insert into marketplace_asset_installs(asset_id, installer_id) values
 ('a0000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001'),
 ('a0000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002'),
 ('a0000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');

-- Signed out: the catalogue reads, in registry order, without retired rows.
set role anon;
set request.jwt.claim.sub='';
do $$
declare v_slugs text;
begin
  select string_agg(slug, ',' order by sort) into v_slugs from public.widget_store_catalogue();
  if v_slugs is distinct from 'tasks,snake' then raise exception 'catalogue order/enabled: %', v_slugs; end if;
  if (select install_count from public.widget_store_catalogue() where slug = 'snake') <> 2 then
    raise exception 'installs are not counted per person across versions';
  end if;
  if (select installed from public.widget_store_catalogue() where slug = 'snake') then
    raise exception 'a visitor reads as installed';
  end if;
  begin
    perform public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000002', 5);
    raise exception 'anon rated';
  exception when insufficient_privilege then null; end;
end$$;

set role authenticated;
-- Ana rates v2 five stars, then changes her mind to four: one rating, on the root.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
select public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000002', 5);
select public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000001', 4);
-- Ben rates two.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
do $$
declare v jsonb;
begin
  v := public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000002', 2);
  if (v->>'ratingCount')::int <> 2 or (v->>'ratingAverage')::numeric <> 3 or (v->>'myRating')::int <> 2 then
    raise exception 'rate answer: %', v;
  end if;
  if (select rating_count from public.widget_store_catalogue() where slug='snake') <> 2
     or (select rating_average from public.widget_store_catalogue() where slug='snake') <> 3
     or (select my_rating from public.widget_store_catalogue() where slug='snake') <> 2
     or not (select installed from public.widget_store_catalogue() where slug='snake') then
    raise exception 'catalogue rating columns are wrong';
  end if;
  -- Ben never installed Tasks: refused.
  begin
    perform public.rate_marketplace_asset('b0000000-0000-4000-8000-000000000001', 5);
    raise exception 'a non-installer rated';
  exception when insufficient_privilege then null; end;
  -- Out of range.
  begin
    perform public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000002', 6);
    raise exception 'six stars accepted';
  exception when invalid_parameter_value then null; end;
  -- No direct writes, and only his own ratings are readable.
  begin
    insert into public.marketplace_asset_ratings(root_id, rater_id, stars)
      values ('b0000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',5);
    raise exception 'direct rating write';
  exception when insufficient_privilege then null; end;
  if (select count(*) from public.marketplace_asset_ratings) <> 1 then
    raise exception 'a rater reads other people''s ratings';
  end if;
  -- Taking it back.
  v := public.rate_marketplace_asset('a0000000-0000-4000-8000-000000000002', null);
  if (v->>'ratingCount')::int <> 1 or (v->>'ratingAverage')::numeric <> 4 then
    raise exception 'unrate answer: %', v;
  end if;
end$$;

-- The author cannot rate their own listing.
reset role;
insert into public.marketplace_asset_installs values ('b0000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-00000000000a', now());
set role authenticated;
set request.jwt.claim.sub='00000000-0000-4000-8000-00000000000a';
do $$begin
  begin
    perform public.rate_marketplace_asset('b0000000-0000-4000-8000-000000000001', 5);
    raise exception 'author rated own listing';
  exception when insufficient_privilege then null; end;
end$$;
rollback;
