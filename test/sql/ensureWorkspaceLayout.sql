-- Run with psql -v ON_ERROR_STOP=1 in an empty disposable database.
-- Existing cluster roles: anon, authenticated, service_role (as in Supabase).
begin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create table public.profiles(id uuid primary key, storage_mode text not null default 'cloud');
grant select on public.profiles to authenticated;
insert into public.profiles values('00000000-0000-4000-8000-000000000001','cloud'),('00000000-0000-4000-8000-000000000002','cloud'),('00000000-0000-4000-8000-000000000003','local');
create table public.workspace_layouts(user_id uuid primary key, layout jsonb not null, rev bigint not null default 1, updated_at timestamptz not null default now(), origin text);
alter table public.workspace_layouts enable row level security;
create policy own_read on public.workspace_layouts for select using (auth.uid() = user_id);
create policy own_insert on public.workspace_layouts for insert with check (auth.uid() = user_id);
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
grant select, insert on public.workspace_layouts to authenticated;
\ir ../../supabase/migrations/20261117150000_ensure_workspace_layout.sql
-- Someone else already has a canvas of their own.
insert into workspace_layouts(user_id, layout, rev) values('00000000-0000-4000-8000-000000000002','{"workspaces":[{"id":"mine","name":"Mine","dashboards":[]}]}',7);
set role authenticated;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare r record; l jsonb;
begin
 select * into r from public.ensure_workspace_layout('mobile');
 if not r.created or r.rev <> 1 then raise exception 'not created: %', r; end if;
 select layout into l from workspace_layouts;
 if (select count(*) from workspace_layouts) <> 1 then raise exception 'reads another account'; end if;
 if jsonb_array_length(l->'workspaces') <> 2 then raise exception 'workspaces'; end if;
 if l#>>'{workspaces,0,name}' <> 'Workspace 1' or jsonb_array_length(l#>'{workspaces,0,dashboards}') <> 3 then raise exception 'first workspace'; end if;
 if l#>>'{workspaces,1,name}' <> 'Workspace 2' or jsonb_array_length(l#>'{workspaces,1,dashboards}') <> 1 then raise exception 'second workspace'; end if;
 if l#>>'{workspaces,0,dashboards,2,name}' <> 'Screen 3' then raise exception 'screen names'; end if;
 if l->>'activeWorkspaceId' <> l#>>'{workspaces,0,id}' then raise exception 'active workspace'; end if;
 if l#>>'{workspaces,0,activeDashboardId}' <> l#>>'{workspaces,0,dashboards,0,id}' then raise exception 'active screen'; end if;
 if (select count(distinct d->>'id') from jsonb_array_elements(l->'workspaces') w, jsonb_array_elements(w->'dashboards') d) <> 4 then raise exception 'screen ids'; end if;
 if (select origin from workspace_layouts) <> 'mobile' then raise exception 'origin'; end if;
 -- Asking again changes nothing.
 select * into r from public.ensure_workspace_layout('mobile');
 if r.created or r.rev <> 1 then raise exception 'created twice: %', r; end if;
 if (select layout from workspace_layouts) <> l then raise exception 'layout rewritten'; end if;
end$$;
-- An existing canvas is left exactly as it is.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
do $$
declare r record;
begin
 select * into r from public.ensure_workspace_layout('mobile');
 if r.created or r.rev <> 7 then raise exception 'existing layout touched: %', r; end if;
 if (select layout#>>'{workspaces,0,name}' from workspace_layouts) <> 'Mine' then raise exception 'existing layout replaced'; end if;
end$$;
-- Privacy mode keeps the canvas off the cloud: nothing is created.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
do $$
declare r record;
begin
 select * into r from public.ensure_workspace_layout('mobile');
 if r.created or r.rev <> 0 then raise exception 'privacy mode seeded: %', r; end if;
 if exists(select 1 from workspace_layouts) then raise exception 'privacy mode row'; end if;
end$$;
set request.jwt.claim.sub='';
do $$begin
 begin
  perform public.ensure_workspace_layout('mobile');
  raise exception 'signed-out seed';
 exception when others then if sqlerrm <> 'not authenticated' then raise; end if; end;
end$$;
reset role;
rollback;
