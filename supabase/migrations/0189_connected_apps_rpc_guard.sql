-- Close the SECURITY DEFINER gap in 0185's connected-app guard.
--
-- 0185 puts a restrictive "No connected apps" policy on the credential and
-- account-security tables, so a token Supabase's OAuth server minted for a
-- connected app (Claude, through /mcp) reads and writes none of them through
-- PostgREST. A SECURITY DEFINER function runs as its owner and bypasses RLS,
-- though, and three of them that `authenticated` may call write exactly those
-- tables:
--
--   create_widget_api_token   mints a long-lived nxw_ credential for the account
--   revoke_widget_api_token   revokes one
--   user_docs_wipe            deletes the vault, sync credentials and every doc
--
-- With the same token Claude holds, any of them is one POST to /rest/v1/rpc away,
-- no /mcp involved. Each now refuses a connected-app token up front. A browser
-- session or the mobile app's session never carries `client_id`, so neither
-- notices; the Nitro routes that call these keep working unchanged.
--
-- Bodies are copied verbatim from their latest definitions (0148 for the token
-- pair, 0170 for the wipe) with only the guard added, so signatures and grants
-- stay exactly as they were.

-- Repeated from 0185 (identical), so this migration also stands on its own.
create or replace function public.session_is_not_connected_app()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'client_id', '') = ''
$$;

revoke all on function public.session_is_not_connected_app() from public;
grant execute on function public.session_is_not_connected_app() to authenticated;

create or replace function public.create_widget_api_token(
  p_name    text,
  p_hash    text,
  p_prefix  text,
  p_lineage text default null,
  p_expires timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id  uuid;
  v_n   integer;
begin
  if v_uid is null then
    raise exception 'sign in' using errcode = '42501';
  end if;
  if not public.session_is_not_connected_app() then
    raise exception 'connected apps cannot create API tokens' using errcode = '42501';
  end if;
  select count(*) into v_n from public.widget_api_tokens t
    where t.owner_id = v_uid and t.revoked_at is null;
  if v_n >= 20 then
    raise exception 'you already have 20 active tokens' using errcode = '22023';
  end if;
  -- A token scoped to a lineage must be scoped to one the caller owns, or it
  -- would be a token that names someone else's widget.
  if p_lineage is not null
     and private.widget_lineage_originator(p_lineage) is distinct from v_uid then
    raise exception 'that is not your widget' using errcode = '42501';
  end if;

  insert into public.widget_api_tokens (owner_id, name, token_hash, prefix, lineage_id, expires_at)
  values (v_uid, p_name, p_hash, p_prefix, p_lineage, p_expires)
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'prefix', p_prefix);
end;
$$;

grant execute on function public.create_widget_api_token(text, text, text, text, timestamptz)
  to authenticated;

create or replace function public.revoke_widget_api_token(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return false;
  end if;
  if not public.session_is_not_connected_app() then
    raise exception 'connected apps cannot revoke API tokens' using errcode = '42501';
  end if;
  update public.widget_api_tokens
     set revoked_at = now()
   where id = p_id and owner_id = v_uid and revoked_at is null;
  return found;
end;
$$;

grant execute on function public.revoke_widget_api_token(uuid) to authenticated;

create or replace function public.user_docs_wipe()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if not public.session_is_not_connected_app() then
    raise exception 'connected apps cannot wipe the account' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.phones
    where user_id = v_uid
      and (twilio_number_sid is not null
        or geny_image_uuid is not null
        or geny_recipe_uuid is not null
        or geny_instance_uuid is not null)
  ) then
    raise exception 'phones_provisioned'
      using hint = 'Delete your phones before activating privacy mode';
  end if;
  delete from public.phone_messages where user_id = v_uid;
  delete from public.phones where user_id = v_uid;
  delete from public.user_docs where user_id = v_uid;
  delete from public.user_secrets where user_id = v_uid;
  delete from public.widget_build_jobs where user_id = v_uid;
  delete from public.copilot_runs where user_id = v_uid;
  delete from public.agent_deployments where user_id = v_uid;
  delete from public.agent_runs where user_id = v_uid;
  delete from public.agent_signals where user_id = v_uid;
  -- Legacy snapshot-sync leftovers (kept read-only for migration; a privacy-mode user
  -- explicitly wants nothing of theirs in the cloud).
  delete from public.sync_credentials where user_id = v_uid;
  delete from public.user_sync where user_id = v_uid;
end;
$$;

revoke execute on function public.user_docs_wipe() from public, anon;
grant execute on function public.user_docs_wipe() to authenticated;
