// Per-widget view mode ('ui' = show the running widget, 'prompt' = show the
// codegen / version-history / logs editor). Lifted out of WidgetBox into shared
// state so three places can drive it without prop-drilling or template refs:
//   - the widget's own header button / context menu (toggle one widget)
//   - WidgetView itself (switch to 'ui' after a generate, 'prompt' on a link pick)
//   - a Group header (fan the toggle OUT to every member widget at once)
// It's ephemeral UI state (not persisted) — on reload every widget shows its UI.

export type ViewMode = 'ui' | 'prompt'

export function useWidgetView() {
  // Keyed by widget id; absent = default 'ui'. A reactive object (not a Map) so
  // Vue tracks per-id reads/writes through useState's deep reactivity.
  const views = useState<Record<string, ViewMode>>('nexow-widget-views', () => ({}))

  function get(widgetId: string): ViewMode {
    return views.value[widgetId] ?? 'ui'
  }

  function set(widgetId: string, mode: ViewMode) {
    views.value = { ...views.value, [widgetId]: mode }
  }

  function toggle(widgetId: string) {
    set(widgetId, get(widgetId) === 'prompt' ? 'ui' : 'prompt')
  }

  /** Forget a widget's view mode (on unmount/removal) so the map can't grow
   *  unbounded across a long session. */
  function clear(widgetId: string) {
    const next = { ...views.value }
    delete next[widgetId]
    views.value = next
  }

  return { views, get, set, toggle, clear }
}
