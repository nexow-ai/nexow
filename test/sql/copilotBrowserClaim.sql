begin;
insert into auth.users(id) values('00000000-0000-0000-0000-00000000a801') on conflict do nothing;
insert into public.copilot_runs(id,user_id,conversation_id,turn_id,payload,status)
values('00000000-0000-0000-0000-00000000a810','00000000-0000-0000-0000-00000000a801','atomic-claim','atomic-claim','{}','running');
insert into public.copilot_run_calls(run_id,call_id,user_id,name,input_hash)
values('00000000-0000-0000-0000-00000000a810','claim-regression','00000000-0000-0000-0000-00000000a801','messages','hash');
do $$
declare
  owner_id uuid:='00000000-0000-0000-0000-00000000a801';
  run_id uuid:='00000000-0000-0000-0000-00000000a810';
begin
  if has_function_privilege('anon','public.claim_copilot_browser_call(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','private.claim_copilot_browser_call(uuid,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.claim_copilot_browser_call(uuid,uuid,text)','EXECUTE')
    then raise exception 'Client can bypass the request authentication boundary'; end if;
  if public.claim_copilot_browser_call('00000000-0000-0000-0000-00000000a802',run_id,'claim-regression') then raise exception 'Other owner claimed call'; end if;
  if not public.claim_copilot_browser_call(owner_id,run_id,'claim-regression') then raise exception 'Active call not claimed'; end if;
  if public.claim_copilot_browser_call(owner_id,run_id,'claim-regression') then raise exception 'Call claimed twice'; end if;
  update public.copilot_run_calls set claimed_at=null,answered_at=now() where call_id='claim-regression';
  if public.claim_copilot_browser_call(owner_id,run_id,'claim-regression') then raise exception 'Answered call claimed'; end if;
  update public.copilot_run_calls set answered_at=null where call_id='claim-regression';
  update public.copilot_runs set cancelled_at=now() where id=run_id;
  if public.claim_copilot_browser_call(owner_id,run_id,'claim-regression') then raise exception 'Stopped run claimed call'; end if;
  update public.copilot_runs set cancelled_at=null,status='done' where id=run_id;
  if public.claim_copilot_browser_call(owner_id,run_id,'claim-regression') then raise exception 'Completed run claimed call'; end if;
end;
$$;
set local role service_role;
select public.claim_copilot_browser_call('00000000-0000-0000-0000-00000000a801','00000000-0000-0000-0000-00000000a810','missing') as missing_call_is_false;
reset role;
rollback;
