// DashboardCanvas: the pick shield — choosing a widget by pointer while a link
// pick ("Link to…", a rhombus-port drag) or a "Group with…" multi-select runs.
import { computed, type Ref } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'
import type { useLinkPick } from '~/composables/links/useLinkPick'
import type { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import type { Rect } from '~/utils/dashboard/layout'

export interface CanvasPickingDeps {
  linkPick: ReturnType<typeof useLinkPick>
  selection: ReturnType<typeof useWidgetSelection>
  visibleFreeWidgets: Ref<Widget[]>
  reflow: Ref<boolean>
  reflowRects: Ref<Map<string, Rect>>
  canvasPoint: (clientX: number, clientY: number) => { x: number; y: number } | null
  pointFrac: (clientX: number, clientY: number) => { fx: number; fy: number } | null
}

export function createCanvasPicking({ linkPick, selection, visibleFreeWidgets, reflow, reflowRects, canvasPoint, pointFrac }: CanvasPickingDeps) {
  // While a pick is active (link drag/menu OR "Group with…"), a full-canvas overlay
  // captures pointer events — without it, a widget's sandboxed iframe would swallow
  // the move/release and the pick would never resolve. The target is found by
  // geometry (which box contains the pointer), not elementFromPoint.
  const linkPicking = computed(() => !!linkPick.sourceId.value)
  // The shield is also up during the "Group with…" / "Join with…" multi-select so
  // clicks anywhere on a widget (even over its iframe) toggle selection.
  const picking = computed(() => linkPicking.value || selection.selecting.value)
  const linkDragging = computed(() => linkPick.dragging.value)

  // Free, visible widget under the pointer (members live inside groups, not on
  // the canvas, so they're excluded). Used by link-pick and multi-select.
  // While reflowing, boxes are laid out by pixel rects — fraction geometry would
  // miss/mis-hit, so prefer those rects when present.
  function widgetAt(clientX: number, clientY: number): string | null {
    const ws = visibleFreeWidgets.value
    if (reflow.value) {
      const pt = canvasPoint(clientX, clientY)
      if (!pt) return null
      const rects = reflowRects.value
      for (let i = ws.length - 1; i >= 0; i--) {
        const w = ws[i]
        if (!w) continue
        const r = rects.get(w.id)
        if (r && pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) return w.id
      }
      return null
    }
    const p = pointFrac(clientX, clientY)
    if (!p) return null
    for (let i = ws.length - 1; i >= 0; i--) {
      const w = ws[i]
      if (w && p.fx >= w.fx && p.fx <= w.fx + w.fw && p.fy >= w.fy && p.fy <= w.fy + w.fh) return w.id
    }
    return null
  }

  function onPickMove(e: PointerEvent) {
    if (linkPick.dragging.value) linkPick.movePointer(e.clientX, e.clientY)
  }
  // Multi-select uses click (not pointerup) so the context-menu click that
  // entered the mode — whose pointerup can land on the freshly-mounted shield —
  // does not immediately unselect the seed widget.
  function onSelectionClick(e: MouseEvent) {
    if (!selection.selecting.value) return
    const wid = widgetAt(e.clientX, e.clientY)
    if (wid) selection.toggle(wid)
  }
  function onPickUp(e: PointerEvent) {
    if (selection.selecting.value) return
    // Link pick.
    const tid = widgetAt(e.clientX, e.clientY)
    if (tid && tid !== linkPick.sourceId.value) linkPick.choose(tid)
    else linkPick.reset()
    linkPick.endDrag()
  }

  return { picking, linkDragging, onPickMove, onSelectionClick, onPickUp }
}
