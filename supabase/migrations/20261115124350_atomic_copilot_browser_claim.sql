-- Serialize consent claims with Stop. A separate run SELECT and call UPDATE can
-- otherwise approve a late effect after another device cancelled the parent.
create or replace function private.claim_copilot_browser_call(p_user uuid,p_run uuid,p_call text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  owner_run public.copilot_runs%rowtype;
begin
  if p_user is null or p_run is null or p_call is null or char_length(p_call) not between 1 and 200
    then return false; end if;
  select * into owner_run from public.copilot_runs where id=p_run and user_id=p_user for update;
  if not found or owner_run.status <> 'running' or owner_run.cancelled_at is not null then return false; end if;
  update public.copilot_run_calls set claimed_at=clock_timestamp()
    where run_id=p_run and call_id=p_call and user_id=p_user and claimed_at is null and answered_at is null;
  return found;
end;
$$;
create or replace function public.claim_copilot_browser_call(p_user uuid,p_run uuid,p_call text)
returns boolean language sql security invoker set search_path='' as $$
  select private.claim_copilot_browser_call(p_user,p_run,p_call);
$$;
revoke all on function private.claim_copilot_browser_call(uuid,uuid,text),public.claim_copilot_browser_call(uuid,uuid,text) from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.claim_copilot_browser_call(uuid,uuid,text),public.claim_copilot_browser_call(uuid,uuid,text) to service_role;
