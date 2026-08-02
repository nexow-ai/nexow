// The "Insert web page" dialog — opened from the canvas context menu and the
// header toolbar, which live in different component trees and cannot hand each
// other a ref. Same shape as useReportBugModal: shared state here, one mounted
// component in app.vue.
//
// It carries a drop point because the two callers want different placement. The
// context menu knows where the pointer was and should land the box under it; the
// toolbar has no such point and should let the layout choose a free slot. `null`
// is therefore meaningful, not missing.

export interface InsertWebRequest {
  /** Canvas coordinates to centre the new box on; null = next free slot. */
  at: { x: number; y: number } | null
  /** Which screen it belongs to; null = whichever is active when it's confirmed. */
  dashboardId: string | null
}

export function useInsertWebModal() {
  const open = useState('nexow-insert-web-open', () => false)
  const request = useState<InsertWebRequest>('nexow-insert-web-request', () => ({ at: null, dashboardId: null }))

  function show(opts: Partial<InsertWebRequest> = {}) {
    request.value = { at: opts.at ?? null, dashboardId: opts.dashboardId ?? null }
    open.value = true
  }

  function close() {
    open.value = false
  }

  return { open, request, show, close }
}
