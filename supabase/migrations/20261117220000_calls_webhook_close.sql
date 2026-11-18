-- Calls: let the LiveKit webhook close a call (room_finished).
--
-- The calls tables grant SELECT only and every write is a SECURITY DEFINER RPC. The webhook has no
-- user, so it gets one narrow door of its own: close an open call, nothing else. private.close_call
-- is idempotent (an already-closed call is left alone), so LiveKit retrying a webhook is harmless.

create or replace function public.webhook_close_call(p_call uuid, p_reason text default 'room_finished')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.close_call(
    p_call,
    -- A call nobody answered is missed, not ended.
    case when exists (select 1 from public.calls where id = p_call and answered_at is null) then 'missed' else 'ended' end,
    p_reason
  );
end;
$$;

revoke all on function public.webhook_close_call(uuid, text) from public, anon, authenticated;
grant execute on function public.webhook_close_call(uuid, text) to service_role;
