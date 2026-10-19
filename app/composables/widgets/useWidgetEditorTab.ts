// Which editor tab a widget's prompt panel is showing — Chat / Wires / Docs / Code /
// Backend / Data / API / Terminal / Stats. Lifted out of PromptPanel into shared state so the widget
// header (and a group's fan-out) can open a specific tab without prop-drilling.
// Ephemeral, like useWidgetView: a reload lands every widget on Chat.

import { useWidgetView } from '~/composables/widgets/useWidgetView'

export type WidgetEditorTab = 'prompt' | 'docs' | 'code' | 'backend' | 'data' | 'api' | 'logs' | 'links' | 'stats'

// Order IS the tab strip's order (and the header's icon cluster). Docs sits immediately
// before Code: it is what the widget says about itself, and reading that first is cheaper
// than reading the module — especially for a widget you installed or forked.
export const WIDGET_EDITOR_TABS: readonly WidgetEditorTab[] = [
  'prompt',
  'links',
  'docs',
  'code',
  'backend',
  'data',
  'api',
  'logs',
  'stats'
] as const

/** Icons + i18n keys matching PromptPanel's tab strip. `appOnly` tabs exist only for
 *  APP widgets (a tree with app.json + backend/): the strip and the header's icon
 *  cluster both hide them otherwise. */
export const WIDGET_EDITOR_TAB_META: Record<
  WidgetEditorTab,
  { icon: string, labelKey: string, appOnly?: boolean }
> = {
  prompt: { icon: 'i-lucide-message-square', labelKey: 'widget.tabs.prompt' },
  links: { icon: 'i-lucide-link', labelKey: 'widget.tabs.links' },
  docs: { icon: 'i-lucide-book-open', labelKey: 'widget.tabs.docs' },
  code: { icon: 'i-lucide-code', labelKey: 'widget.tabs.code' },
  backend: { icon: 'i-lucide-server', labelKey: 'widget.tabs.backend', appOnly: true },
  data: { icon: 'i-lucide-database', labelKey: 'widget.tabs.data', appOnly: true },
  api: { icon: 'i-lucide-webhook', labelKey: 'widget.tabs.api' },
  logs: { icon: 'i-lucide-terminal', labelKey: 'widget.tabs.logs' },
  stats: { icon: 'i-lucide-activity', labelKey: 'widget.tabs.stats' }
}

export function useWidgetEditorTab() {
  // Keyed by widget id; absent = default 'prompt'. Reactive object (not a Map)
  // so Vue tracks per-id reads/writes through useState's deep reactivity.
  const tabs = useState<Record<string, WidgetEditorTab>>('nexow-widget-editor-tabs', () => ({}))
  const view = useWidgetView()

  function get(widgetId: string): WidgetEditorTab {
    return tabs.value[widgetId] ?? 'prompt'
  }

  function set(widgetId: string, tab: WidgetEditorTab) {
    tabs.value = { ...tabs.value, [widgetId]: tab }
  }

  /** Enter the editor on a tab. Clicking the already-open tab returns to the
   *  running widget — same toggle feel as the old single edit button. */
  function open(widgetId: string, tab: WidgetEditorTab) {
    if (view.get(widgetId) === 'prompt' && get(widgetId) === tab) {
      view.set(widgetId, 'ui')
      return
    }
    set(widgetId, tab)
    view.set(widgetId, 'prompt')
  }

  /** Forget a widget's tab (on unmount/removal) so the map can't grow unbounded. */
  function clear(widgetId: string) {
    if (!(widgetId in tabs.value)) return
    const next = { ...tabs.value }
    delete next[widgetId]
    tabs.value = next
  }

  return { tabs, get, set, open, clear }
}
