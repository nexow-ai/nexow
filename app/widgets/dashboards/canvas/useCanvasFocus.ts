// DashboardCanvas: focus and selection — which box is focused, which board
// element is selected, and the canvas's own keyboard handling (Escape, Delete).
// The one place canvas focus/selection lives, so keyboard navigation can join it.
import { computed, ref, watch, type Ref } from 'vue'
import type { Dashboard, useDashboards } from '~/composables/widgets/useDashboards'
import type { useLinkPick } from '~/composables/links/useLinkPick'
import type { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'

type Dashboards = ReturnType<typeof useDashboards>

export interface CanvasFocusDeps {
  dashboard: () => Dashboard
  canvasEl: Ref<HTMLElement | null>
  focusedWidgetId: Ref<string | null>
  linkPick: ReturnType<typeof useLinkPick>
  selection: ReturnType<typeof useWidgetSelection>
  screenVisible: Ref<boolean>
  locked: Ref<boolean>
  raiseFloatingWidget: Dashboards['raiseFloatingWidget']
  applyBoardPlan: Dashboards['applyBoardPlan']
}

export function useCanvasFocus({
  dashboard,
  canvasEl,
  focusedWidgetId,
  linkPick,
  selection,
  screenVisible,
  locked,
  raiseFloatingWidget,
  applyBoardPlan
}: CanvasFocusDeps) {
  const temporaryReveal = useState<string | null>('nexow-temporary-widget-reveal', () => null)
  /** Focus a free widget, and if it is a window bring it to the front of that stack. */
  function focusWidgetBox(id: string) {
    if (temporaryReveal.value !== id) temporaryReveal.value = null
    focusedWidgetId.value = id
    raiseFloatingWidget(dashboard().id, id)
  }

  // The selected whiteboard annotations. One selected shows its own toolbar; several
  // move together and get the multi-select bar (align, order, duplicate, delete).
  const selectedBoardIds = ref<string[]>([])
  /** The single selection, or null when none / several — what one element's toolbar and
   *  the insert flow (select what you just added) read and write. */
  const selectedBoardId = computed<string | null>({
    get: () => (selectedBoardIds.value.length === 1 ? selectedBoardIds.value[0]! : null),
    set: (v) => { selectedBoardIds.value = v ? [v] : [] }
  })
  /** A press on an element: shift/⌘ toggles it in or out; a press on a member of a
   *  multi-selection keeps it (so the group can be dragged); otherwise it is the selection. */
  function selectBoard(id: string, mode: 'replace' | 'toggle' | 'keep' = 'replace') {
    const ids = selectedBoardIds.value
    if (mode === 'toggle') {
      selectedBoardIds.value = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
    } else if (mode === 'keep' && ids.includes(id)) {
      return
    } else if (ids.length !== 1 || ids[0] !== id) {
      selectedBoardIds.value = [id]
    }
    focusedWidgetId.value = null
  }
  // The just-inserted element mounts straight into text editing — type right away,
  // no double-click hunt. Cleared as soon as the selection moves elsewhere.
  const autoEditBoardId = ref<string | null>(null)
  watch(selectedBoardId, (v) => {
    if (v !== autoEditBoardId.value) autoEditBoardId.value = null
  })
  // Focusing a widget dismisses the annotation selection (and its toolbar) —
  // the two selections never coexist, like widget focus vs multi-select.
  watch(focusedWidgetId, (v) => {
    if (v) selectedBoardIds.value = []
  })
  // An element deleted elsewhere (undo, another device, the copilot) leaves the selection.
  watch(() => [dashboard().boardElements, dashboard().boardElements?.length] as const, ([list]) => {
    if (!selectedBoardIds.value.length) return
    const live = new Set((list ?? []).map((e) => e.id))
    const kept = selectedBoardIds.value.filter((id) => live.has(id))
    if (kept.length !== selectedBoardIds.value.length) selectedBoardIds.value = kept
  })

  // Clicking empty canvas (or Escape) cancels an in-progress pick + clears the
  // multi-select.
  function onCanvasPointerDown() {
    temporaryReveal.value = null
    focusedWidgetId.value = null
    // Widget iframes keep keyboard focus after a click on this non-focusable
    // layer. Pull focus here so +/− reach the parent shortcut listener.
    canvasEl.value?.focus({ preventScroll: true })
    linkPick.reset()
    selection.clear()
    selectedBoardIds.value = []
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (linkPick.sourceId.value) linkPick.reset()
      selection.clear()
      selectedBoardIds.value = []
      return
    }
    // Delete/Backspace removes the selected board elements (one undo step) — but never
    // while the keystroke belongs to a text field (editing an element's content, an input…).
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBoardIds.value.length && screenVisible.value && !locked.value) {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      applyBoardPlan({ adds: [], updates: [], removes: [...selectedBoardIds.value] }, dashboard().id)
      selectedBoardIds.value = []
    }
  }

  return { focusWidgetBox, selectedBoardId, selectedBoardIds, selectBoard, autoEditBoardId, onCanvasPointerDown, onKeydown }
}
