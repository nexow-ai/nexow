// Which kind of widget each box on the canvas holds (see widgetContentKind) — a reactive
// map the chrome reads synchronously, like usePhoneWidgets.
//
// The authoritative test needs the widget's code, which lives in IndexedDB and arrives
// asynchronously, so chrome that decides while rendering (the footer toolbar) cannot run
// it. View.vue, which loads the code, writes here; everything else reads. Absent = not
// known yet, which reads as "not code": the footer appears once the code is in.

import type { WidgetContentKind } from '~/utils/dashboard/widgetContentKind'

export function useWidgetContentKinds() {
  const map = useState<Record<string, WidgetContentKind>>('nexow-widget-content-kinds', () => ({}))

  /** Record (kind) or forget (null) what `widgetId` holds. */
  function set(widgetId: string, kind: WidgetContentKind | null): void {
    if ((map.value[widgetId] ?? null) === kind) return
    if (!kind) {
      const next = { ...map.value }
      delete next[widgetId]
      map.value = next
      return
    }
    map.value = { ...map.value, [widgetId]: kind }
  }

  function kindOf(widgetId: string): WidgetContentKind | undefined {
    return map.value[widgetId]
  }

  /** A program — the only kind whose chrome carries the builder's editor tabs. */
  function isCode(widgetId: string): boolean {
    return map.value[widgetId] === 'code'
  }

  return { map, set, kindOf, isCode }
}
