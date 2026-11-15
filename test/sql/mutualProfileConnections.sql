-- Run in an isolated database with the social schema and this migration loaded.
begin;
insert into auth.users(id) select ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,6) i;
insert into public.profiles(id,username) select id,'mutual-test-'||right(id::text,1) from auth.users where id::text like '00000000-0000-0000-0000-%';
insert into public.profile_friends values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003'),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003');
insert into public.profile_follows(follower_id,following_id) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000004'),
 ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002'),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000005'),
 ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000002');
insert into public.profile_blocks values ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000001');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
do $$ declare r record; begin
 select * into strict r from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid]);
 assert r.friends_count=1, 'mutual friendship must use both users';
 assert r.followed_by_count=1, 'blocked followers must not leak through counts';
 assert r.friends->0->>'id'='00000000-0000-0000-0000-000000000003';
 assert r.followed_by->0->>'id'='00000000-0000-0000-0000-000000000004';
 begin
  perform public.mutual_profile_connections(array_fill('00000000-0000-0000-0000-000000000002'::uuid,array[25]));
  raise exception 'expected batch cap';
 exception when others then
  if sqlerrm <> 'too_many_profiles' then raise; end if;
 end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000006',true);
do $$ declare r record; begin
 select * into strict r from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid]);
 assert r.friends_count=0 and r.followed_by_count=0, 'must not reuse another viewer graph';
end $$;
select set_config('request.jwt.claim.sub','',true);
do $$ begin assert (select count(*)=0 from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid])); end $$;
reset role;
insert into auth.mfa_factors(user_id,status) values ('00000000-0000-0000-0000-000000000001','verified');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select set_config('request.jwt.claims','{"aal":"aal1"}',true);
do $$ begin assert (select count(*)=0 from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid])), 'unverified MFA must not expose private social context'; end $$;
select set_config('request.jwt.claims','{"aal":"aal2"}',true);
do $$ begin assert (select friends_count=1 from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid])), 'verified MFA restores viewer-relative access'; end $$;
reset role;
insert into public.profile_blocks values ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
do $$ begin assert (select count(*)=0 from public.mutual_profile_connections(array['00000000-0000-0000-0000-000000000002'::uuid])), 'blocked target must be absent'; end $$;
rollback;
