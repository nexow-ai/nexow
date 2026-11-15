-- Durable, service-only delivery queue. Inbox records remain independent of push preferences.
create table public.notification_push_outbox (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 actor_id uuid references public.profiles(id) on delete cascade,
 source_key text not null,
 category text not null check(category in ('likes','comments','follows','messages','builds','mentions','invitations','alerts','system')),
 title text not null,
 url text not null,
 data jsonb not null default '{}'::jsonb,
 attempts int not null default 0,
 available_at timestamptz not null default now(),
 lease_until timestamptz,
 delivered_at timestamptz,
 created_at timestamptz not null default now(),
 unique(user_id,source_key)
);
alter table public.notification_push_outbox enable row level security;
revoke all on public.notification_push_outbox from public,anon,authenticated;
grant select,insert,update,delete on public.notification_push_outbox to service_role;
create index notification_push_outbox_due on public.notification_push_outbox(available_at) where delivered_at is null;

create function private.enqueue_notification_push() returns trigger language plpgsql security definer set search_path='' as $$
declare v_recipient uuid; v_category text; v_url text; v_data jsonb; v_title text;
begin
 if tg_table_name='profile_notifications' then
  v_category := case when new.type in ('like','comment_like') then 'likes'
    when new.type in ('comment','reply') then 'comments' when new.type='follow' then 'follows'
    when new.type='mention' then 'mentions' when new.type in ('connection_request','connection_accepted','collab_invite') then 'invitations' else 'system' end;
  if not private.chat_room_blocked(new.recipient_id,new.actor_id) then
   insert into public.notification_push_outbox(user_id,actor_id,source_key,category,title,url,data)
   values(new.recipient_id,new.actor_id,'notification:'||new.id,v_category,'New activity on Nexow',
     case when new.post_id is not null then '/p/'||new.post_id else '/?account=notices' end,
     jsonb_build_object('notificationId',new.id,'profileId',new.actor_id,'type',new.type) ||
       case when new.post_id is not null then jsonb_build_object('postId',new.post_id) else '{}'::jsonb end)
   on conflict(user_id,source_key) do nothing;
  end if;
 elsif tg_table_name='dm_messages' then
  if not private.chat_room_blocked(new.recipient_id,new.sender_id) then
   insert into public.notification_push_outbox(user_id,actor_id,source_key,category,title,url,data)
    values(new.recipient_id,new.sender_id,'dm:'||new.id,'messages','New message on Nexow','/?account=messages&peer='||new.sender_id,
      jsonb_build_object('conversationId',new.conversation_id,'peerId',new.sender_id)) on conflict(user_id,source_key) do nothing;
  end if;
 elsif tg_table_name='dm_group_messages' then
  insert into public.notification_push_outbox(user_id,actor_id,source_key,category,title,url,data)
   select m.profile_id,new.sender_id,'group-message:'||new.id,'messages','New group message on Nexow','/?account=messages&group='||new.group_id,
    jsonb_build_object('groupId',new.group_id) from public.dm_group_members m
    where m.group_id=new.group_id and m.profile_id<>new.sender_id and not private.chat_room_blocked(m.profile_id,new.sender_id)
   on conflict(user_id,source_key) do nothing;
 elsif tg_table_name='widget_build_jobs' then
  if tg_op='UPDATE' and new.status is not distinct from old.status then return new; end if;
  if new.status not in ('queued','running','done','error') then return new; end if;
  v_category := case when new.status in ('queued','running') then 'started' else new.status end;
  v_title := case new.status when 'done' then 'Your widget is ready' when 'error' then 'Widget build needs attention' else 'Widget build started' end;
  insert into public.notification_push_outbox(user_id,source_key,category,title,url,data)
   values(new.user_id,'build:'||new.id||':'||v_category,'builds',v_title,'/?widget='||new.widget_id,
    jsonb_build_object('widgetId',new.widget_id,'jobId',new.id,'status',new.status)) on conflict(user_id,source_key) do nothing;
 end if;
 return new;
end $$;
revoke all on function private.enqueue_notification_push() from public,anon,authenticated;
create trigger profile_notifications_push after insert on public.profile_notifications for each row execute function private.enqueue_notification_push();
create trigger dm_messages_push after insert on public.dm_messages for each row execute function private.enqueue_notification_push();
create trigger dm_group_messages_push after insert on public.dm_group_messages for each row execute function private.enqueue_notification_push();
create trigger widget_build_jobs_push after insert or update of status on public.widget_build_jobs for each row execute function private.enqueue_notification_push();

-- Atomic leases prevent two scheduled ticks from delivering the same batch.
create function private.claim_notification_push(p_limit int default 20)
returns setof public.notification_push_outbox language plpgsql security definer set search_path='' as $$
begin
 delete from public.notification_push_outbox where created_at < now()-interval '7 days';
 update public.notification_push_outbox q set delivered_at=now()
 where q.delivered_at is null and (q.attempts>=5 or q.created_at<now()-interval '1 day'
  or (q.actor_id is not null and private.chat_room_blocked(q.user_id,q.actor_id))
  or (q.data ? 'groupId' and not private.is_dm_group_member((q.data->>'groupId')::uuid,q.user_id)));
 return query
  update public.notification_push_outbox q set lease_until=now()+interval '2 minutes',attempts=q.attempts+1
  where q.id in (select p.id from public.notification_push_outbox p
   where p.delivered_at is null and p.available_at<=now() and (p.lease_until is null or p.lease_until<now())
   order by p.available_at,p.id for update skip locked limit greatest(1,least(p_limit,20))) returning q.*;
end $$;
revoke all on function private.claim_notification_push(int) from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.claim_notification_push(int) to service_role;
create function public.claim_notification_push(p_limit int default 20)
returns setof public.notification_push_outbox language sql security invoker set search_path='' as $$
 select * from private.claim_notification_push(p_limit);
$$;
revoke all on function public.claim_notification_push(int) from public,anon,authenticated;
grant execute on function public.claim_notification_push(int) to service_role;
