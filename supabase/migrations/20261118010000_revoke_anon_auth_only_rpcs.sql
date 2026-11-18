-- Signed-in-only RPCs (mutations scoped to auth.uid()) must not be callable by anon.
-- Revoke from PUBLIC too (the default grant), then re-grant to the roles that use them.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef and p.proname in (
      'add_private_room_member','cancel_connection_request','create_dm_group',
      'create_marketplace_order','create_widget_api_token','delete_chat_message',
      'disable_widget_api','disable_widget_data_feed','install_shared_theme',
      'uninstall_shared_theme','join_public_room','publish_marketplace_asset',
      'publish_widget_api','publish_widget_data_feed','respond_connection_request',
      'revoke_widget_api_token','send_connection_request','send_direct_message',
      'send_dm_group_message','set_post_pinned','touch_room_presence',
      'widget_app_join','widget_room_configure','widget_room_delete',
      'my_marketplace_identity','marketplace_royalties_earned','marketplace_royalties_total')
  loop
    execute format('revoke execute on function %s from public, anon', r.fn);
    execute format('grant execute on function %s to authenticated, service_role', r.fn);
  end loop;
end $$;
