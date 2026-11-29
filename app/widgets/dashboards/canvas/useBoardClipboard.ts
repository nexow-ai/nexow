// DashboardCanvas: copy, cut, paste and duplicate board elements. Rides the real
// clipboard events under its own MIME type, so a copy here pastes on another screen or
// another tab, text copied elsewhere still pastes as text, and the canvas's image/file
// paste (canvasDrop) is untouched — it only reacts to files. Pasted data is untrusted
// and rebuilt field by field (cleanBoardElement).
import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { cleanBoardElement, endpointId, type BoardElement, type BoardEndpoint } from '~/utils/dashboard/boardElement'
import type { Dashboard, useDashboards } from '~/composables/widgets/useDashboards'

export const BOARD_CLIPBOARD_MIME = 'application/x-nexow-board+json'
const PASTE_OFFSET = 0.02

type PlanAdd = { ref?: string; element: Omit<BoardElement, 'id'> }

/**
 * Adds that recreate `els` `offset` down-right of where they were. A connector whose
 * end is in the set binds to the copy (by ref); an end outside it keeps its target.
 */
export function planBoardPaste(els: ReadonlyArray<Omit<BoardElement, 'id'> & { id?: string }>, offset = PASTE_OFFSET): PlanAdd[] {
  const inSet = new Set(els.map((e) => e.id).filter((id): id is string => !!id))
  const rebind = (end: BoardEndpoint): BoardEndpoint => {
    const id = endpointId(end)
    if (!id) {
      const p = end as { x: number; y: number }
      return { x: p.x + offset, y: p.y + offset }
    }
    return inSet.has(id) ? { ...(end as { id: string }), id: `ref:${id}` } : end
  }
  return els.map(({ id, ...rest }) => {
    const element: Omit<BoardElement, 'id'> = { ...rest, fx: rest.fx + offset, fy: rest.fy + offset }
    delete element.locked
    if (element.from) element.from = rebind(element.from)
    if (element.to) element.to = rebind(element.to)
    return { ...(id ? { ref: id } : {}), element }
  })
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
}

export interface BoardClipboardDeps {
  dashboard: () => Dashboard
  selectedIds: Ref<string[]>
  /** This canvas is the one on display and editable. */
  enabled: () => boolean
  applyBoardPlan: ReturnType<typeof useDashboards>['applyBoardPlan']
}

export function useBoardClipboard({ dashboard, selectedIds, enabled, applyBoardPlan }: BoardClipboardDeps) {
  const selected = () => {
    const want = new Set(selectedIds.value)
    return (dashboard().boardElements ?? []).filter((e) => want.has(e.id))
  }

  function paste(els: Array<Omit<BoardElement, 'id'> & { id?: string }>) {
    if (!els.length) return
    const out = applyBoardPlan({ adds: planBoardPaste(els), updates: [], removes: [] }, dashboard().id)
    if (out?.ids.length) selectedIds.value = out.ids
  }

  /** ⌘D and the multi-select bar's Duplicate. */
  function duplicate() {
    if (enabled()) paste(selected())
  }

  function onCopy(e: ClipboardEvent, cut = false) {
    if (!enabled() || !selectedIds.value.length || isTypingTarget(e.target)) return
    // A text selection on the page (inside a doc card, say) is what's being copied.
    if (window.getSelection()?.toString()) return
    const els = selected()
    if (!els.length || !e.clipboardData) return
    e.clipboardData.setData(BOARD_CLIPBOARD_MIME, JSON.stringify(els))
    // Anywhere else, the elements paste as their text.
    e.clipboardData.setData('text/plain', els.map((x) => x.content ?? x.src ?? '').filter(Boolean).join('\n\n'))
    e.preventDefault()
    if (cut) {
      applyBoardPlan({ adds: [], updates: [], removes: els.map((x) => x.id) }, dashboard().id)
      selectedIds.value = []
    }
  }
  const onCut = (e: ClipboardEvent) => onCopy(e, true)

  function onPaste(e: ClipboardEvent) {
    if (!enabled() || isTypingTarget(e.target)) return
    const raw = e.clipboardData?.getData(BOARD_CLIPBOARD_MIME)
    if (!raw) return
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return }
    if (!Array.isArray(parsed)) return
    const els = parsed.slice(0, 200).flatMap((r) => {
      const clean = cleanBoardElement(r)
      const id = (r as { id?: unknown })?.id
      return clean ? [{ ...clean, ...(typeof id === 'string' ? { id } : {}) }] : []
    })
    if (!els.length) return
    e.preventDefault()
    e.stopImmediatePropagation()
    paste(els)
  }

  function onKeydown(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'd' || e.shiftKey || e.altKey) return
    if (!enabled() || !selectedIds.value.length || isTypingTarget(e.target)) return
    // ⌘D is the browser's bookmark shortcut; with board elements selected it's ours.
    e.preventDefault()
    duplicate()
  }

  onMounted(() => {
    window.addEventListener('copy', onCopy)
    window.addEventListener('cut', onCut)
    // Capture: a board paste is claimed before canvasDrop's file paste looks at it.
    window.addEventListener('paste', onPaste, true)
    window.addEventListener('keydown', onKeydown)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('copy', onCopy)
    window.removeEventListener('cut', onCut)
    window.removeEventListener('paste', onPaste, true)
    window.removeEventListener('keydown', onKeydown)
  })

  return { duplicate }
}
