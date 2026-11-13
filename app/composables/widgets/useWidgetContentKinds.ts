// Which kind of widget each box on the canvas holds (see widgetContentKind) — a reactive
// map the chrome reads synchronously, like usePhoneWidgets.
//
// The authoritative test needs the widget's code, which lives in IndexedDB and arrives
// asynchronously, so chrome that decides while rendering (the footer toolbar, the header's
// edit button) cannot run it. View.vue, which loads the code, writes here; everything else
// reads. Absent = not known yet, which reads as "not code" and "no editor": the chrome
// appears once the code is in.

import type { WidgetContentKind } from '~/utils/dashboard/widgetContentKind'

/** What the widget's edit view opens: the AI builder (a program), or the starter's own
 *  editor — the phone's settings, the website address, the file editor. */
export type WidgetEditorKind = 'builder' | 'phone' | 'embed' | 'file'

export interface WidgetContentEntry {
  kind: WidgetContentKind
  /** Null: nothing worth opening from the chrome (a photo, a camera, a desktop, an empty
   *  widget — the builder exists for them, but only as a way to start over). */
  editor: WidgetEditorKind | null
}

export function useWidgetContentKinds() {
  const map = useState<Record<string, WidgetContentEntry>>('nexow-widget-content-kinds', () => ({}))

  /** Record (entry) or forget (null) what `widgetId` holds. */
  function set(widgetId: string, entry: WidgetContentEntry | null): void {
    const prev = map.value[widgetId]
    if (!entry) {
      if (!prev) return
      const next = { ...map.value }
      delete next[widgetId]
      map.value = next
      return
    }
    if (prev && prev.kind === entry.kind && prev.editor === entry.editor) return
    map.value = { ...map.value, [widgetId]: entry }
  }

  function kindOf(widgetId: string): WidgetContentKind | undefined {
    return map.value[widgetId]?.kind
  }

  function editorOf(widgetId: string): WidgetEditorKind | null {
    return map.value[widgetId]?.editor ?? null
  }

  /** A program — the only kind whose chrome carries the builder's editor tabs. */
  function isCode(widgetId: string): boolean {
    return map.value[widgetId]?.kind === 'code'
  }

  return { map, set, kindOf, editorOf, isCode }
}
