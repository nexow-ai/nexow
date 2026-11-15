import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Dashboard, Widget } from '~/widgets/dashboards/types'
import type { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import { makeRoom, nearestFreeRect, SCROLL_AXIS_MAX } from '~/utils/dashboard/layout'

type Point = { x: number; y: number }
type Marquee = { x: number; y: number; w: number; h: number }
export function intersectingWidgets(widgets: readonly Widget[], rect: Marquee, size: { w: number; h: number }): string[] {
  return widgets.filter(w => !w.hidden && !w.groupId && w.fx * size.w <= rect.x + rect.w && (w.fx + w.fw) * size.w >= rect.x && w.fy * size.h <= rect.y + rect.h && (w.fy + w.fh) * size.h >= rect.y).map(w => w.id)
}

/** Canvas coordinates are supplied by the same zoom/scroll conversion as ordinary drags. */
export function useCanvasSelection(d: {
  dashboard: () => Dashboard; enabled: () => boolean; size: Ref<{ w: number; h: number }>;
  point: (x: number, y: number) => Point | null; selection: ReturnType<typeof useWidgetSelection>;
  update: (id: string, patch: Partial<Widget>) => void;
  updateGroup: (id: string, patch: { fx: number; fy: number }) => void;
  zoom?: () => number; beginGesture: () => void; endGesture: () => void; edgeAutoScroll: (x: number, y: number) => boolean;
}) {
  const marquee = ref<Marquee | null>(null)
  const moving = ref(false)
  let cleanup = () => {}
  function startRectangle(e: PointerEvent): boolean {
    if (!d.enabled() || e.button !== 0 || e.pointerType === 'touch') return false
    cleanup()
    const origin = d.point(e.clientX, e.clientY)
    if (!origin) return false
    const original = e.shiftKey || e.metaKey || e.ctrlKey ? [...d.selection.selectedIds.value] : []
    d.selection.selecting.value = false
    d.selection.selectedIds.value = original
    e.preventDefault()
    function move(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      d.edgeAutoScroll(ev.clientX, ev.clientY)
      const p = d.point(ev.clientX, ev.clientY)
      if (!p) return
      marquee.value = { x: Math.min(p.x, origin!.x), y: Math.min(p.y, origin!.y), w: Math.abs(p.x - origin!.x), h: Math.abs(p.y - origin!.y) }
      d.selection.selectedIds.value = [...new Set([...original, ...intersectingWidgets(d.dashboard().widgets, marquee.value, d.size.value)])]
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
  function startGroupDrag(e: PointerEvent, id: string): boolean {
    if (!d.enabled() || e.button !== 0 || !d.selection.has(id) || !d.selection.isMulti.value) return false
    const selected = d.dashboard().widgets.filter(w => d.selection.has(w.id) && !w.groupId && !w.hidden)
    if (selected.length < 2) return false
    e.preventDefault(); e.stopPropagation()
    if (selected.some(w => w.locked)) return true
    cleanup()
    const origin = d.point(e.clientX, e.clientY)
    if (!origin) return true
    const before = selected.map(w => ({ ...w }))
    const { w: cw, h: ch } = d.size.value
    const left = Math.min(...before.map(w => w.fx)), right = Math.max(...before.map(w => w.fx + w.fw))
    const top = Math.min(...before.map(w => w.fy)), bottom = Math.max(...before.map(w => w.fy + w.fh))
    let dx = 0, dy = 0
    d.beginGesture(); moving.value = true
    function apply(x: number, y: number) { for (const w of before) d.update(w.id, { fx: w.fx + x, fy: w.fy + y }) }
    function move(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      d.edgeAutoScroll(ev.clientX, ev.clientY)
      const p = d.point(ev.clientX, ev.clientY)
      if (!p || !cw || !ch) return
      dx = Math.max(-left, Math.min((p.x - origin!.x) / cw, (d.dashboard().allowXScroll ? SCROLL_AXIS_MAX / cw : 1) - right))
      dy = Math.max(-top, Math.min((p.y - origin!.y) / ch, (d.dashboard().allowYScroll ? SCROLL_AXIS_MAX / ch : 1) - bottom))
      const threshold = 3 / (d.zoom?.() || 1)
      const others = d.dashboard().widgets.filter(w => !w.groupId && !w.hidden && !d.selection.has(w.id))
      let bestX = threshold, bestY = threshold
      for (const w of others) {
        for (const edge of [w.fx, w.fx + w.fw]) for (const own of [left, right]) {
          const distance = Math.abs((edge - own - dx) * cw)
          if (distance < bestX) { bestX = distance; dx = edge - own }
        }
        for (const edge of [w.fy, w.fy + w.fh]) for (const own of [top, bottom]) {
          const distance = Math.abs((edge - own - dy) * ch)
          if (distance < bestY) { bestY = distance; dy = edge - own }
        }
      }
      dx = Math.max(-left, Math.min(dx, (d.dashboard().allowXScroll ? SCROLL_AXIS_MAX / cw : 1) - right))
      dy = Math.max(-top, Math.min(dy, (d.dashboard().allowYScroll ? SCROLL_AXIS_MAX / ch : 1) - bottom))
      apply(dx, dy)
    }
    function end(ev: PointerEvent) {
      if (ev.pointerId !== e.pointerId) return
      if (ev.type === 'pointercancel') apply(0, 0)
      else if (dx || dy) {
        // Move neighbours around one rigid envelope, never around each selected member.
        const envelope = { id: '__selection', x: (left + dx) * cw, y: (top + dy) * ch, w: (right - left) * cw, h: (bottom - top) * ch }
        const others = [...d.dashboard().widgets.filter(w => !w.groupId && !d.selection.has(w.id) && !w.floating), ...(d.dashboard().groups ?? [])]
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
          apply(free ? free.x / cw - left : 0, free ? free.y / ch - top : 0)
        }
      }
      cleanup()
    }
    function key(ev: KeyboardEvent) { if (ev.key === 'Escape') { apply(0, 0); cleanup() } }
    window.addEventListener('keydown', key)
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
    cleanup = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
      window.removeEventListener('keydown', key)
      moving.value = false; d.endGesture(); cleanup = () => {}
    }
    return true
  }
  watch(() => d.enabled(), on => { if (!on) cleanup() })
  onBeforeUnmount(() => cleanup())
  return { marquee, moving, startRectangle, startGroupDrag }
}
