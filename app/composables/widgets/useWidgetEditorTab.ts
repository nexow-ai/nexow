// Which editor tab a widget's prompt panel is showing — Chat / Docs / Code / Wires /
// Agents / Backend / Data / Terminal / Stats (the old API tab is the Public API section of Backend).
// Lifted out of PromptPanel into shared state so the widget header (and a group's fan-out)
// can open a specific tab without prop-drilling.
// Ephemeral, like useWidgetView: a reload lands every widget on Chat.

import { useWidgetView } from '~/composables/widgets/useWidgetView'

export type WidgetEditorTab = 'prompt' | 'docs' | 'code' | 'agents' | 'backend' | 'data' | 'logs' | 'links' | 'stats'

// Order IS the tab strip's order (and the footer's icon cluster). Docs sits immediately
// before Code: it is what the widget says about itself, and reading that first is cheaper
// than reading the module — especially for a widget you installed or forked. Wires comes
// right before Backend: both are how this widget meets the world around it — other
// widgets, then the outside — and Backend keeps its Data right beside it. Agents sits
// before Backend: they are what the backend runs on its own, in the cloud.
export const WIDGET_EDITOR_TABS: readonly WidgetEditorTab[] = [
  'prompt',
  'docs',
  'code',
  'links',
  'agents',
  'backend',
  'data',
  'logs',
  'stats'
] as const

/** Icons + i18n keys matching PromptPanel's tab strip. `appOnly` tabs are per-widget
 *  surfaces for APP widgets (a tree with app.json + backend/): the strip and the footer's
 *  icon cluster hide them otherwise — except Data, which a widget without a backend also
 *  gets when its Public API stores records — and a group never fans them out. Backend is
 *  for every code widget: a browser-only one keeps its Public API there. */
export const WIDGET_EDITOR_TAB_META: Record<
  WidgetEditorTab,
  { icon: string, labelKey: string, appOnly?: boolean }
> = {
  prompt: { icon: 'i-lucide-message-square', labelKey: 'widget.tabs.prompt' },
  docs: { icon: 'i-lucide-book-open', labelKey: 'widget.tabs.docs' },
  code: { icon: 'i-lucide-code', labelKey: 'widget.tabs.code' },
  links: { icon: 'i-lucide-link', labelKey: 'widget.tabs.links' },
  agents: { icon: 'i-lucide-bot', labelKey: 'widget.tabs.agents' },
  backend: { icon: 'i-lucide-server', labelKey: 'widget.tabs.backend' },
  data: { icon: 'i-lucide-database', labelKey: 'widget.tabs.data', appOnly: true },
  logs: { icon: 'i-lucide-terminal', labelKey: 'widget.tabs.logs' },
  stats: { icon: 'i-lucide-activity', labelKey: 'widget.tabs.stats' }
}

/** Which editor tabs a widget offers right now — the one rule the tab strip and the
 *  footer's icon cluster both read. During the very first build there is nothing to run,
 *  read or edit yet (no Docs / Code); Wires, Backend, Logs and Stats wait for a build;
 *  Data exists for an app or a Public API that stores records. The selected tab always
 *  stays, so the strip and the body can never disagree mid-build. */
export function visibleEditorTabs(s: {
  firstBuild: boolean
  hasCode: boolean
  isApp: boolean
  storesRecords: boolean
  current?: WidgetEditorTab
}): WidgetEditorTab[] {
  const show: Record<WidgetEditorTab, boolean> = {
    prompt: true,
    docs: !s.firstBuild,
    code: !s.firstBuild,
    links: s.hasCode,
    // Every code widget: one without agents yet is told how to get them.
    agents: s.hasCode || s.isApp,
    backend: s.hasCode || s.isApp,
    data: s.isApp || s.storesRecords,
    logs: s.hasCode,
    stats: s.hasCode
  }
  return WIDGET_EDITOR_TABS.filter(id => show[id] || id === s.current)
}

export function useWidgetEditorTab() {
  // Keyed by widget id; absent = default 'prompt'. Reactive object (not a Map)
  // so Vue tracks per-id reads/writes through useState's deep reactivity.
  const tabs = useState<Record<string, WidgetEditorTab>>('nexow-widget-editor-tabs', () => ({}))
  // Widgets whose editor is currently showing the live preview beside the chat. A build
  // that lands then stays in the editor (the preview shows it) instead of flipping back.
  const previewing = useState<Record<string, true>>('nexow-widget-editor-previewing', () => ({}))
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

  function isPreviewing(widgetId: string): boolean {
    return !!previewing.value[widgetId]
  }

  function setPreviewing(widgetId: string, on: boolean) {
    if (on === isPreviewing(widgetId)) return
    const next = { ...previewing.value }
    if (on) next[widgetId] = true
    else delete next[widgetId]
    previewing.value = next
  }

  return { tabs, get, set, open, clear, isPreviewing, setPreviewing }
}
