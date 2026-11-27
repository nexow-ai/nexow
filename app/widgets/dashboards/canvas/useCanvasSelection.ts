import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Dashboard, Widget } from '~/widgets/dashboards/types'
import type { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import { makeRoom, nearestFreeRect, SCROLL_AXIS_MAX } from '~/utils/dashboard/layout'
import type { BoardElement } from '~/utils/dashboard/boardElement'

type Point = { x: number; y: number }
type Marquee = { x: number; y: number; w: number; h: number }
export function intersectingWidgets(widgets: readonly Widget[], rect: Marquee, size: { w: number; h: number }): string[] {
  return widgets.filter(w => !w.hidden && !w.groupId && w.fx * size.w <= rect.x + rect.w && (w.fx + w.fw) * size.w >= rect.x && w.fy * size.h <= rect.y + rect.h && (w.fy + w.fh) * size.h >= rect.y).map(w => w.id)
}

/** Board elements under a marquee: touched, like widgets — except a frame, which must be
 *  wholly inside it (a marquee drawn INSIDE a frame is picking its contents, not it). */
export function intersectingBoardElements(els: readonly BoardElement[], rect: Marquee, size: { w: number; h: number }): string[] {
  return els.filter((e) => {
    const x0 = e.fx * size.w, y0 = e.fy * size.h, x1 = (e.fx + e.fw) * size.w, y1 = (e.fy + e.fh) * size.h
    if (e.kind === 'frame') return x0 >= rect.x && y0 >= rect.y && x1 <= rect.x + rect.w && y1 <= rect.y + rect.h
    return x0 <= rect.x + rect.w && x1 >= rect.x && y0 <= rect.y + rect.h && y1 >= rect.y
  }).map((e) => e.id)
}

/** Canvas coordinates are supplied by the same zoom/scroll conversion as ordinary drags. */
export function useCanvasSelection(d: {
  dashboard: () => Dashboard; enabled: () => boolean; size: Ref<{ w: number; h: number }>;
  point: (x: number, y: number) => Point | null; selection: ReturnType<typeof useWidgetSelection>;
  update: (id: string, patch: Partial<Widget>) => void;
  updateGroup: (id: string, patch: { fx: number; fy: number }) => void;
  zoom?: () => number; beginGesture: () => void; endGesture: () => void; edgeAutoScroll: (x: number, y: number) => boolean;
  /** The board-element selection the marquee also fills. */
  boardSelection?: Ref<string[]>;
  /** Move a board element (a mixed selection drags board elements with its widgets). */
  updateBoard?: (id: string, patch: { fx: number; fy: number }) => void;
}) {
  const marquee = ref<Marquee | null>(null)
  const moving = ref(false)
  const movingIds = ref<readonly string[]>([])
  let cleanup = () => {}
  function startRectangle(e: PointerEvent): boolean {
    if (!d.enabled() || e.button !== 0 || e.pointerType === 'touch') return false
    cleanup()
    const origin = d.point(e.clientX, e.clientY)
    if (!origin) return false
    const additive = e.shiftKey || e.metaKey || e.ctrlKey
    const original = additive ? [...d.selection.selectedIds.value] : []
    const originalBoard = additive ? [...(d.boardSelection?.value ?? [])] : []
    d.selection.selecting.value = false
    d.selection.selectedIds.value = original
    if (d.boardSelection) d.boardSelection.value = originalBoard
    e.preventDefault()
    function move(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      d.edgeAutoScroll(ev.clientX, ev.clientY)
      const p = d.point(ev.clientX, ev.clientY)
      if (!p) return
      marquee.value = { x: Math.min(p.x, origin!.x), y: Math.min(p.y, origin!.y), w: Math.abs(p.x - origin!.x), h: Math.abs(p.y - origin!.y) }
      d.selection.selectedIds.value = [...new Set([...original, ...intersectingWidgets(d.dashboard().widgets, marquee.value, d.size.value)])]
      if (d.boardSelection) {
        d.boardSelection.value = [...new Set([...originalBoard, ...intersectingBoardElements(d.dashboard().boardElements ?? [], marquee.value, d.size.value)])]
      }
    }
    function key(ev: KeyboardEvent) { if (ev.key === 'Escape') { d.selection.clear(); cleanup() } }
    function end(ev: PointerEvent) { if (ev.pointerId === e.pointerId) cleanup() }
    window.addEventListener('keydown', key)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    cleanup = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', key)
      marquee.value = null; cleanup = () => {}
    }
    return true
  }
  /** Drag a selection of several widgets — or of widgets AND board elements, started
   *  from either — as one rigid set. A board-only selection is the elements' own drag. */
  function startGroupDrag(e: PointerEvent, id: string): boolean {
    if (!d.enabled() || e.button !== 0) return false
    const boardIds = new Set(d.boardSelection?.value ?? [])
    if (!d.selection.has(id) && !boardIds.has(id)) return false
    const selected = d.dashboard().widgets.filter(w => d.selection.has(w.id) && !w.groupId && !w.hidden)
    // A bound connector follows its boxes; it isn't moved itself.
    const boards = d.updateBoard ? (d.dashboard().boardElements ?? []).filter(b => boardIds.has(b.id) && !b.locked && !(b.from && b.to)) : []
    if (!selected.length || selected.length + boards.length < 2) return false
    e.preventDefault(); e.stopPropagation()
    if (selected.some(w => w.locked)) return true
    const boardsBefore = boards.map(b => ({ id: b.id, fx: b.fx, fy: b.fy }))
    cleanup()
    const origin = d.point(e.clientX, e.clientY)
    if (!origin) return true
    const before = selected.map(w => ({ ...w }))
    const { w: cw, h: ch } = d.size.value
    if (!cw || !ch) return true
    const cohort = new Set(before.map(w => w.id))
    // Board elements count toward the walls (nothing in the set is pushed off the origin)
    // but not toward the envelope the neighbours make room for: they overlap freely.
    const all = [...before, ...boards]
    const left = Math.min(...all.map(w => w.fx)), right = Math.max(...all.map(w => w.fx + w.fw))
    const top = Math.min(...all.map(w => w.fy)), bottom = Math.max(...all.map(w => w.fy + w.fh))
    const wl = Math.min(...before.map(w => w.fx)), wr = Math.max(...before.map(w => w.fx + w.fw))
    const wt = Math.min(...before.map(w => w.fy)), wb = Math.max(...before.map(w => w.fy + w.fh))
    let dx = 0, dy = 0
    let frame: number | null = null
    let latest = { x: e.clientX, y: e.clientY }
    let finished = false
    d.beginGesture(); movingIds.value = before.map(w => w.id); moving.value = true
    function apply(x: number, y: number) {
      for (const w of before) {
        const current = d.dashboard().widgets.find(item => item.id === w.id)
        const fx = w.fx + x, fy = w.fy + y
        if (current && (Math.abs(current.fx - fx) > 1e-8 || Math.abs(current.fy - fy) > 1e-8)) d.update(w.id, { fx, fy })
      }
      for (const b of boardsBefore) d.updateBoard!(b.id, { fx: b.fx + x, fy: b.fy + y })
    }
    function track(x: number, y: number, pan: boolean): boolean {
      const panned = pan && d.edgeAutoScroll(x, y)
      const p = d.point(x, y)
      if (!p) return false
      dx = Math.max(-left, Math.min((p.x - origin!.x) / cw, (d.dashboard().allowXScroll ? SCROLL_AXIS_MAX / cw : 1) - right))
      dy = Math.max(-top, Math.min((p.y - origin!.y) / ch, (d.dashboard().allowYScroll ? SCROLL_AXIS_MAX / ch : 1) - bottom))
      const threshold = 3 / (d.zoom?.() || 1)
      const others = d.dashboard().widgets.filter(w => !w.groupId && !w.hidden && !cohort.has(w.id))
      let bestX = threshold, bestY = threshold
      for (const w of others) {
        for (const edge of [w.fx, w.fx + w.fw]) for (const own of [wl, wr]) {
          const distance = Math.abs((edge - own - dx) * cw)
          if (distance < bestX) { bestX = distance; dx = edge - own }
        }
        for (const edge of [w.fy, w.fy + w.fh]) for (const own of [wt, wb]) {
          const distance = Math.abs((edge - own - dy) * ch)
          if (distance < bestY) { bestY = distance; dy = edge - own }
        }
      }
      dx = Math.max(-left, Math.min(dx, (d.dashboard().allowXScroll ? SCROLL_AXIS_MAX / cw : 1) - right))
      dy = Math.max(-top, Math.min(dy, (d.dashboard().allowYScroll ? SCROLL_AXIS_MAX / ch : 1) - bottom))
      apply(dx, dy)
      return panned
    }
    function paint() {
      frame = null
      // A held pointer still pans at the edge. Read content coordinates after
      // scrolling, so the entire cohort stays under the same pointer anchor.
      if (track(latest.x, latest.y, true)) schedule()
    }
    function schedule() { if (frame === null) frame = requestAnimationFrame(paint) }
    function move(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      latest = { x: ev.clientX, y: ev.clientY }
      schedule()
    }
    function scrolled() { schedule() }
    const stopZoom = watch(() => d.zoom?.() ?? 1, schedule, { flush: 'sync' })
    function stopFrame() {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
    }
    function end(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      stopFrame()
      if (ev.type === 'pointercancel') apply(0, 0)
      else {
        // Pointerup can arrive before the next animation frame or at a newer
        // coordinate than the last move. Commit that exact final preview.
        track(ev.clientX, ev.clientY, false)
        if (dx || dy) {
          // Move neighbours around one rigid envelope, never around each selected member.
          const envelope = { id: '__selection', x: (wl + dx) * cw, y: (wt + dy) * ch, w: (wr - wl) * cw, h: (wb - wt) * ch }
          const others = [...d.dashboard().widgets.filter(w => !w.groupId && !cohort.has(w.id) && !w.floating), ...(d.dashboard().groups ?? [])]
          const rects = [envelope, ...others.map(w => ({ id: w.id, x: w.fx * cw, y: w.fy * ch, w: w.fw * cw, h: w.fh * ch }))]
          const bounds = { w: (d.dashboard().allowXScroll ? SCROLL_AXIS_MAX : cw), h: (d.dashboard().allowYScroll ? SCROLL_AXIS_MAX : ch) }
          const result = makeRoom(rects, envelope.id, bounds, { immovable: others.filter(w => w.locked).map(w => w.id), prefer: Math.abs(dx) > Math.abs(dy) ? 'x' : 'y' })
          if (result) {
            for (const w of others) {
              const r = result.get(w.id)
              if (!r) continue
              const patch = { fx: r.x / cw, fy: r.y / ch }
              if (d.dashboard().groups?.some(g => g.id === w.id)) d.updateGroup(w.id, patch)
              else d.update(w.id, patch)
            }
          } else {
            const free = nearestFreeRect(rects, envelope.id, bounds)
            apply(free ? free.x / cw - wl : 0, free ? free.y / ch - wt : 0)
          }
        }
      }
      finished = true
      cleanup()
    }
    function key(ev: KeyboardEvent) { if (ev.key === 'Escape') { apply(0, 0); cleanup() } }
    window.addEventListener('keydown', key)
    window.addEventListener('scroll', scrolled, true)
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
    cleanup = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', key)
      window.removeEventListener('scroll', scrolled, true)
      stopZoom(); stopFrame()
      if (!finished) apply(0, 0)
      movingIds.value = []; moving.value = false; d.endGesture(); cleanup = () => {}
    }
    return true
  }
  watch(() => d.enabled(), on => { if (!on) cleanup() })
  onBeforeUnmount(() => cleanup())
  return { marquee, moving, movingIds, startRectangle, startGroupDrag }
}
