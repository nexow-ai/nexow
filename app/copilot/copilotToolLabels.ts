// How a Copilot tool call reads in the timeline: its short mono title and its kind
// (icon / category). Re-exported by copilotTools.ts.

/** A short mono "command" title for the timeline step. */
export function copilotToolTitle(name: string): string {
  switch (name) {
    case 'web_search': return 'web.search'
    case 'list_connections': return 'connections.list'
    case 'query_database': return 'db.query'
    case 'read_sheet': return 'sheet.read'
    case 'calendar': return 'calendar'
    case 'mail': return 'mail'
    case 'whatsapp': return 'whatsapp'
    case 'market_history': return 'market.history'
    case 'social_feed': return 'social.feed'
    case 'vector_search': return 'vector.search'
    case 'account_snapshot': return 'broker.account'
    case 'list_widgets': return 'widgets.list'
    case 'read_widget': return 'widget.read'
    case 'create_widget': return 'widget.create'
    case 'refine_widget': return 'widget.refine'
    case 'arrange_widgets': return 'widgets.arrange'
    case 'link_widgets': return 'widgets.link'
    case 'list_links': return 'links.list'
    case 'list_screens': return 'screens.list'
    case 'create_screen': return 'screen.create'
    case 'switch_screen': return 'screen.switch'
    case 'place_order': return 'broker.order'
    case 'close_position': return 'broker.close'
    case 'run_agents': return 'crew.run'
    case 'app_state': return 'app.state'
    case 'open_surface': return 'app.open'
    case 'close_surface': return 'app.close'
    case 'manage_workspace': return 'workspace.manage'
    case 'manage_screen': return 'screen.manage'
    case 'widget_action': return 'widget.action'
    case 'build_dashboard': return 'dashboard.build'
    case 'look': return 'screen.look'
    case 'read_widget_data': return 'widget.data'
    case 'app_settings': return 'app.settings'
    case 'canvas_elements': return 'canvas.elements'
    case 'add_content': return 'content.add'
    case 'web_widget': return 'web.drive'
    case 'phone': return 'phone'
    case 'screen_recording': return 'screen.record'
    case 'arrange_canvas': return 'canvas.arrange'
    case 'revert_last_change': return 'layout.revert'
    case 'find_people': return 'people.find'
    case 'messages': return 'messages'
    case 'notifications': return 'notifications'
    case 'community_post': return 'community.post'
    case 'marketplace': return 'marketplace'
    case 'library': return 'library'
    default: return name
  }
}

/** Map a tool name → a UI "kind" (icon/category) for the timeline. */
export function copilotToolKind(name: string): string {
  switch (name) {
    case 'web_search': return 'search'
    case 'query_database': return 'db'
    case 'read_sheet': return 'db'
    case 'calendar':
    case 'mail':
    case 'whatsapp': return 'social'
    case 'market_history': return 'market'
    case 'social_feed': return 'social'
    case 'vector_search': return 'vector'
    case 'account_snapshot': return 'account'
    case 'list_widgets':
    case 'read_widget':
    case 'arrange_widgets':
    case 'list_screens':
    case 'create_screen':
    case 'switch_screen': return 'widget'
    case 'link_widgets':
    case 'list_links': return 'link'
    case 'create_widget':
    case 'refine_widget': return 'build'
    case 'place_order':
    case 'close_position': return 'trade'
    case 'list_connections': return 'plug'
    case 'run_agents': return 'crew'
    case 'build_dashboard': return 'build'
    case 'look': return 'look'
    case 'find_people':
    case 'messages':
    case 'community_post': return 'social'
    case 'notifications': return 'bell'
    case 'app_state':
    case 'open_surface':
    case 'close_surface':
    case 'manage_workspace':
    case 'manage_screen':
    case 'widget_action':
    case 'canvas_elements':
    case 'add_content':
    case 'web_widget':
    case 'phone':
    case 'screen_recording':
    case 'arrange_canvas':
    case 'app_settings':
    case 'revert_last_change':
    case 'marketplace':
    case 'library':
    case 'read_widget_data': return 'app'
    default: return 'tool'
  }
}
