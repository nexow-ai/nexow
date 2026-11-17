-- Run with psql -v ON_ERROR_STOP=1 in an empty disposable database.
-- Existing cluster roles: anon, authenticated, service_role (as in Supabase).
begin;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function public.session_meets_mfa() returns boolean language sql stable as $$ select coalesce(current_setting('test.mfa',true),'true') = 'true' $$;
create table public.dm_groups(id uuid primary key, creator_id uuid, title text);
create table public.dm_group_members(group_id uuid, profile_id uuid, primary key(group_id,profile_id));
create function private.is_dm_group_member(g uuid,p uuid) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from public.dm_group_members where group_id=g and profile_id=p)$$;
grant usage on schema auth,private to authenticated;
grant execute on function auth.uid(),public.session_meets_mfa(),private.is_dm_group_member(uuid,uuid) to authenticated;
\ir ../../supabase/migrations/20261117140000_dm_group_member_rename.sql
insert into dm_groups values('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','Crew');
insert into dm_groups values('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','Other');
insert into dm_group_members values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003');
set role authenticated;
-- A member who did not create the group renames it; the title is trimmed.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
select public.rename_dm_group('10000000-0000-4000-8000-000000000001','  Weekend crew ');
do $$begin
 begin
  perform public.rename_dm_group('10000000-0000-4000-8000-000000000001','   ');
  raise exception 'blank title accepted';
 exception when others then if sqlerrm <> 'invalid_title' then raise; end if; end;
 begin
  perform public.rename_dm_group('10000000-0000-4000-8000-000000000001',repeat('x',81));
  raise exception 'long title accepted';
 exception when others then if sqlerrm <> 'invalid_title' then raise; end if; end;
 -- Not a member of the other group: refused, and nothing is written directly.
 begin
  perform public.rename_dm_group('10000000-0000-4000-8000-000000000002','Hijack');
  raise exception 'outsider renamed a group';
 exception when insufficient_privilege then null; end;
 begin
  update public.dm_groups set title='Hijack';
  raise exception 'direct table write';
 exception when insufficient_privilege then null; end;
end$$;
-- The creator still can.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
select public.rename_dm_group('10000000-0000-4000-8000-000000000001','Weekend crew 2');
set test.mfa='false';
do $$begin
 begin
  perform public.rename_dm_group('10000000-0000-4000-8000-000000000001','No MFA');
  raise exception 'MFA rename bypass';
 exception when insufficient_privilege then null; end;
end$$;
set test.mfa='true';
set request.jwt.claim.sub='';
do $$begin
 begin
  perform public.rename_dm_group('10000000-0000-4000-8000-000000000001','Anonymous');
  raise exception 'signed-out rename';
 exception when insufficient_privilege then null; end;
end$$;
reset role;
do $$begin
 if (select title from dm_groups where id='10000000-0000-4000-8000-000000000001') <> 'Weekend crew 2' then raise exception 'wrong title'; end if;
 if (select title from dm_groups where id='10000000-0000-4000-8000-000000000002') <> 'Other' then raise exception 'other group renamed'; end if;
end$$;
rollback;
