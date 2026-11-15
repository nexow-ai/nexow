begin;
insert into auth.users(id) values ('cccccccc-1111-4111-8111-111111111111'), ('cccccccc-2222-4222-8222-222222222222') on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-1111-4111-8111-111111111111', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-1111-4111-8111-111111111111","role":"authenticated"}', true);
insert into public.user_notification_preferences(user_id, preferences) values ('cccccccc-1111-4111-8111-111111111111', '{"likes":false,"messages":true}');
do $$ begin
  assert (select count(*) from public.user_notification_preferences where user_id = 'cccccccc-1111-4111-8111-111111111111') = 1, 'owner can read own preferences';
  begin
    update public.user_notification_preferences set preferences = '{"messages":"yes"}' where user_id = 'cccccccc-1111-4111-8111-111111111111';
    raise exception 'non-boolean preference accepted';
  exception when check_violation then null; end;
end $$;
select set_config('request.jwt.claim.sub', 'cccccccc-2222-4222-8222-222222222222', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-2222-4222-8222-222222222222","role":"authenticated"}', true);
do $$ begin
  assert (select count(*) from public.user_notification_preferences) = 0, 'other user cannot read preferences';
  begin
    insert into public.user_notification_preferences(user_id) values ('cccccccc-1111-4111-8111-111111111111');
    raise exception 'cross-account insert allowed';
  exception when insufficient_privilege then null; end;
  update public.user_notification_preferences set preferences = '{}' where user_id = 'cccccccc-1111-4111-8111-111111111111';
  assert not found, 'other user cannot update preferences';
end $$;
-- Enrolling a verified factor immediately removes direct table access at AAL1.
reset role;
insert into auth.mfa_factors(user_id, status) values
  ('cccccccc-1111-4111-8111-111111111111', 'verified'),
  ('cccccccc-2222-4222-8222-222222222222', 'verified');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-1111-4111-8111-111111111111', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
do $$ begin
  assert (select count(*) from public.user_notification_preferences) = 0, 'verified-factor AAL1 cannot read own preferences';
  update public.user_notification_preferences set preferences = '{}' where user_id = 'cccccccc-1111-4111-8111-111111111111';
  assert not found, 'verified-factor AAL1 cannot update own preferences';
  begin
    insert into public.user_notification_preferences(user_id, preferences)
      values ('cccccccc-1111-4111-8111-111111111111', '{"messages":false}')
      on conflict (user_id) do update set preferences = excluded.preferences;
    raise exception 'verified-factor AAL1 upsert allowed';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub', 'cccccccc-2222-4222-8222-222222222222', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-2222-4222-8222-222222222222","role":"authenticated","aal":"aal1"}', true);
do $$ begin
  begin
    insert into public.user_notification_preferences(user_id) values ('cccccccc-2222-4222-8222-222222222222');
    raise exception 'verified-factor AAL1 insert allowed';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims', '{"sub":"cccccccc-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}', true);
insert into public.user_notification_preferences(user_id, preferences)
  values ('cccccccc-2222-4222-8222-222222222222', '{"messages":true}');
do $$ begin
  assert (select count(*) from public.user_notification_preferences) = 1, 'verified-factor AAL2 can insert and read own preferences';
  assert not exists (select 1 from public.user_notification_preferences where user_id = 'cccccccc-1111-4111-8111-111111111111'), 'AAL2 retains cross-account isolation';
end $$;
select set_config('request.jwt.claim.sub', 'cccccccc-1111-4111-8111-111111111111', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
do $$ begin
  assert (select count(*) from public.user_notification_preferences) = 1, 'verified-factor AAL2 can read existing preferences';
  update public.user_notification_preferences set preferences = '{"messages":false}' where user_id = 'cccccccc-1111-4111-8111-111111111111';
  assert found, 'verified-factor AAL2 can update own preferences';
  assert (select preferences ->> 'messages' from public.user_notification_preferences where user_id = 'cccccccc-1111-4111-8111-111111111111') = 'false', 'AAL2 update persists';
end $$;
set local role anon;
do $$ begin
  begin
    perform * from public.user_notification_preferences;
    raise exception 'anon read allowed';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
