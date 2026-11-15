begin;
insert into auth.users(id) values('00000000-0000-0000-0000-000000000001');
insert into public.profiles(id,username) values('00000000-0000-0000-0000-000000000001','quota-test');
insert into public.user_docs(user_id,collection,doc_id,data) values('00000000-0000-0000-0000-000000000001','widget','quota-widget','{}');
set local role service_role;
select public.create_limited_collab_session('00000000-0000-0000-0000-000000000001','screen-1','workspace','Screen',true,1);
do $$ begin
 begin
  perform public.create_widget_data_session('00000000-0000-0000-0000-000000000001','quota-widget','Widget','{"code":"export function render(){}"}','[]','{}',3,1);
  raise exception 'widget bypassed active screen quota';
 exception when others then if sqlerrm<>'session_limit' then raise; end if; end;
end $$;
update public.screen_collab_sessions set status='ended';
select public.create_widget_data_session('00000000-0000-0000-0000-000000000001','quota-widget','Widget','{"code":"export function render(){}"}','[]','{}',3,1);
do $$ begin
 begin
  perform public.create_limited_collab_session('00000000-0000-0000-0000-000000000001','screen-2','workspace','Screen',true,1);
  raise exception 'screen bypassed active widget quota';
 exception when others then if sqlerrm<>'tooManySessions' then raise; end if; end;
end $$;
reset role;
do $$ begin
 assert not has_function_privilege('authenticated','public.create_limited_collab_session(uuid,text,text,text,boolean,integer)','execute');
 assert not has_function_privilege('authenticated','private.create_limited_collab_session(uuid,text,text,text,boolean,integer)','execute');
end $$;
rollback;
