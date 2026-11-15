// Which widgets on screen are APP widgets (tree carries app.json + backend/index.js).
//
// Shared, ephemeral, keyed by widget id. Written wherever the ACTIVE version is read
// (useWidgetVersions.refresh, useWidgetCode.loadCode) so chrome that never loads a tree —
// the hover footer's editor tabs, the app badge — can ask without an IndexedDB
// round-trip of its own. Absent = not known yet = not an app.

export interface WidgetAppStateEntry {
  isApp: boolean
  /** The record's Public API spec has records steps, so a widget without a backend still
   *  has a Data tab. Known only once the builder has read the record
   *  (useWidgetVersions.refresh) — the boot path reads versions, not records. */
  storesRecords?: boolean
}

export function useWidgetAppState() {
  return useState<Record<string, WidgetAppStateEntry>>('nexow-widget-apps', () => ({}))
}

/** Record whether a widget's active tree is an app (and, from a reader that has the
 *  record, whether its Public API stores records — omitted keeps what is known). No-op
 *  when unchanged, so the shared map does not churn every time a panel re-reads its record. */
export function markWidgetApp(
  state: { value: Record<string, WidgetAppStateEntry> },
  widgetId: string,
  isApp: boolean,
  storesRecords?: boolean
): void {
  if (!widgetId) return
  const prev = state.value[widgetId]
  const records = storesRecords ?? prev?.storesRecords
  if (prev?.isApp === isApp && prev?.storesRecords === records) return
  state.value = { ...state.value, [widgetId]: records === undefined ? { isApp } : { isApp, storesRecords: records } }
}
