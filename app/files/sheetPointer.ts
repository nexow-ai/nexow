// Pointer gestures of the spreadsheet grid that outlive the element they start on:
// dragging out a selection (scrolling on when the pointer leaves the grid) and dragging
// a column's edge. Plain DOM: window listeners and one animation-frame loop.

export interface DragOptions {
  /** The scrolling box; holding the pointer past its edges scrolls it. */
  scroller: HTMLElement
  /** The sticky headers' sizes (the cells start past them). */
  inset: () => { top: number, left: number }
  axis: 'both' | 'x' | 'y'
  /** The pointer is at (x, y), in client coordinates. */
  onPoint: (x: number, y: number) => void
}

/** Follow a drag until the pointer is released. Returns a function that ends it early. */
export function trackDrag(start: PointerEvent, o: DragOptions): () => void {
  let x = start.clientX
  let y = start.clientY
  let frame = 0
  const onMove = (e: PointerEvent) => {
    x = e.clientX
    y = e.clientY
    o.onPoint(x, y)
  }
  const tick = () => {
    const rect = o.scroller.getBoundingClientRect()
    const inset = o.inset()
    const dy = o.axis === 'x' ? 0 : y > rect.bottom - 8 ? 24 : y < rect.top + inset.top ? -24 : 0
    const dx = o.axis === 'y' ? 0 : x > rect.right - 8 ? 32 : x < rect.left + inset.left ? -32 : 0
    if (dx || dy) {
      o.scroller.scrollBy(dx, dy)
      o.onPoint(x, y)
    }
    frame = requestAnimationFrame(tick)
  }
  const stop = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
  frame = requestAnimationFrame(tick)
  return stop
}

/** Drag a column edge from width `from`: `onWidth` while it moves, `onDone` at release.
 *  `scale` converts client pixels to the grid's own (the app may be zoomed). */
export function trackResize(
  start: PointerEvent,
  from: number,
  scale: number,
  onWidth: (w: number) => void,
  onDone: (w: number) => void
): void {
  let w = from
  const onMove = (e: PointerEvent) => {
    w = Math.max(16, Math.round(from + (e.clientX - start.clientX) / scale))
    onWidth(w)
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    onDone(w)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}
