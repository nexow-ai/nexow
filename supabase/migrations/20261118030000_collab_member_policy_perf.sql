-- is_collab_member runs inside the screen-collab realtime.messages policies on every
-- join and broadcast/presence insert. Same semantics as 0129, but one sessions lookup
-- and two primary-key probes on profile_blocks (blocker_id, blocked_id) instead of an
-- OR-join the planner can't index.
create or replace function private.is_collab_member(p_session uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_collab_roster(p_session, p_viewer)
     and exists (
       select 1
         from public.screen_collab_sessions s
        where s.id = p_session
          and s.status = 'live'
          and not exists (select 1 from public.profile_blocks b
                           where b.blocker_id = p_viewer and b.blocked_id = s.owner_id)
          and not exists (select 1 from public.profile_blocks b
                           where b.blocker_id = s.owner_id and b.blocked_id = p_viewer)
     )
$$;
