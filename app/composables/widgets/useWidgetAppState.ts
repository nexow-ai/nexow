// Which widgets on screen are APP widgets (tree carries app.json + backend/index.js).
//
// Shared, ephemeral, keyed by widget id. Written wherever the ACTIVE version is read
// (useWidgetVersions.refresh, useWidgetCode.loadCode) so chrome that never loads a tree —
// the header's editor-tab icon cluster, the app badge — can ask without an IndexedDB
// round-trip of its own. Absent = not known yet = not an app.

export interface WidgetAppStateEntry {
  isApp: boolean
}

export function useWidgetAppState() {
  return useState<Record<string, WidgetAppStateEntry>>('nexow-widget-apps', () => ({}))
}

/** Record whether a widget's active tree is an app. No-op when unchanged, so the
 *  shared map does not churn every time a panel re-reads its record. */
export function markWidgetApp(
  state: { value: Record<string, WidgetAppStateEntry> },
  widgetId: string,
  isApp: boolean
): void {
  if (!widgetId) return
  if (state.value[widgetId]?.isApp === isApp) return
  state.value = { ...state.value, [widgetId]: { isApp } }
}
