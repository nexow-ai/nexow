// DashboardCanvas: focus and selection — which box is focused, which board
// element is selected, and the canvas's own keyboard handling (Escape, Delete).
// The one place canvas focus/selection lives, so keyboard navigation can join it.
import { ref, watch, type Ref } from 'vue'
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
  removeBoardElement: Dashboards['removeBoardElement']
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
  removeBoardElement
}: CanvasFocusDeps) {
  const temporaryReveal = useState<string | null>('nexow-temporary-widget-reveal', () => null)
  /** Focus a free widget, and if it is a window bring it to the front of that stack. */
  function focusWidgetBox(id: string) {
    if (temporaryReveal.value !== id) temporaryReveal.value = null
    focusedWidgetId.value = id
    raiseFloatingWidget(dashboard().id, id)
  }

  // The selected whiteboard annotation (its toolbar shows, Delete removes it).
  const selectedBoardId = ref<string | null>(null)
  // The just-inserted element mounts straight into text editing — type right away,
  // no double-click hunt. Cleared as soon as the selection moves elsewhere.
  const autoEditBoardId = ref<string | null>(null)
  watch(selectedBoardId, (v) => {
    if (v !== autoEditBoardId.value) autoEditBoardId.value = null
  })
  // Focusing a widget dismisses the annotation selection (and its toolbar) —
  // the two selections never coexist, like widget focus vs multi-select.
  watch(focusedWidgetId, (v) => {
    if (v) selectedBoardId.value = null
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
    selectedBoardId.value = null
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (linkPick.sourceId.value) linkPick.reset()
      selection.clear()
      selectedBoardId.value = null
      return
    }
    // Delete/Backspace removes the selected board element — but never while the
    // keystroke belongs to a text field (editing an element's content, an input…).
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBoardId.value && screenVisible.value && !locked.value) {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      removeBoardElement(dashboard().id, selectedBoardId.value)
      selectedBoardId.value = null
    }
  }

  return { focusWidgetBox, selectedBoardId, autoEditBoardId, onCanvasPointerDown, onKeydown }
}
