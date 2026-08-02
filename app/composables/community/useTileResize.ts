// Shared sizing state for span-grid tiles (the Explore mosaic and moodboards).
// The host wires a TileResizeGrip per tile and the grip offers three ways to
// resize, because dragging alone can't reach every size — a tile in the last
// column or the last visible row has its grip against the window edge, so the
// half-track of pointer travel needed to grow it doesn't exist:
//
//   drag  — `start` measures the tile and seeds the preview, `move` snaps the
//           dragged size live (the dense grid reflows in place), `end` commits.
//   tap   — `cycle` steps small → medium → large → small, from anywhere.
//   keys  — `step` nudges one axis a track at a time on the focused grip.
//
// The preview span is what the host should RENDER for the resizing tile.

import {
  MAX_TILE_SPAN,
  nextTileSize,
  sameSpan,
  snapSpan,
  stepSpan,
  type TileSpan,
  type TileUnit
} from '~/utils/community/tileSpan'

export function useTileResize(opts: {
  /** The tile's committed span (what the grid renders when not resizing). */
  spanOf: (id: string) => TileSpan
  /** Persist a committed span change. */
  commit: (id: string, span: TileSpan) => void
  /** CSS selector resolving the grip's tile root via closest(). */
  tileSelector: string
  gapPx?: number
  /** Largest span per axis; defaults to the full grid width. A getter when the
   *  grid is responsive — the marketplace shelf changes column count with the
   *  panel's width, and a cap captured at setup would go stale on the first drag
   *  of the panel edge. */
  max?: number | (() => number)
  /** Largest VERTICAL span, when it differs from `max`. A one-column grid still
   *  lets a tile grow downwards. */
  maxY?: number | (() => number)
  /** The scrolling ancestor, for deciding whether a grip sits against the bottom
   *  edge (where growing has to happen inward). Defaults to the Explore mosaic's. */
  scrollerSelector?: string
}) {
  const gap = opts.gapPx ?? 2
  const maxOf = () => {
    const value = typeof opts.max === 'function' ? opts.max() : opts.max
    return value ?? MAX_TILE_SPAN
  }
  const maxYOf = () => {
    const value = typeof opts.maxY === 'function' ? opts.maxY() : opts.maxY
    return value ?? maxOf()
  }

  const resizing = ref<{ id: string, preview: TileSpan } | null>(null)
  /** Briefly set after a commit so the host can pulse the tile. */
  const justResized = ref<string | null>(null)
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let dragUnit: TileUnit = { w: 0, h: 0 }
  let dragBase = { w: 0, h: 0 }
  /** When the grip sits on the grid's right/bottom edge, grow inward instead. */
  let dragAtRightEdge = false
  let dragAtBottomEdge = false

  function spanFor(id: string): TileSpan {
    if (resizing.value?.id === id) return resizing.value.preview
    return opts.spanOf(id)
  }

  function apply(id: string, span: TileSpan) {
    if (sameSpan(span, opts.spanOf(id))) return
    opts.commit(id, span)
    justResized.value = id
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      justResized.value = null
      settleTimer = null
    }, 500)
  }

  function start(id: string, origin: HTMLElement) {
    const tile = origin.closest(opts.tileSelector)
    if (!(tile instanceof HTMLElement)) return
    const rect = tile.getBoundingClientRect()
    const span = opts.spanOf(id)
    dragAtRightEdge = false
    dragAtBottomEdge = false
    const grid = tile.parentElement
    if (grid instanceof HTMLElement) {
      const gridRect = grid.getBoundingClientRect()
      dragAtRightEdge = rect.right >= gridRect.right - 6
      const scroller = grid.closest(opts.scrollerSelector ?? '[data-explore-scroller]')
      const bounds = scroller instanceof HTMLElement ? scroller.getBoundingClientRect() : gridRect
      dragAtBottomEdge = rect.bottom >= bounds.bottom - 6
    }
    dragUnit = {
      w: (rect.width - (span.x - 1) * gap) / span.x,
      h: (rect.height - (span.y - 1) * gap) / span.y
    }
    dragBase = { w: rect.width, h: rect.height }
    resizing.value = { id, preview: span }
  }

  function move(delta: { dx: number, dy: number }) {
    const current = resizing.value
    if (!current) return
    const dx = dragAtRightEdge ? -delta.dx : delta.dx
    const dy = dragAtBottomEdge ? -delta.dy : delta.dy
    const preview = snapSpan(dragBase.w + dx, dragBase.h + dy, dragUnit, gap, maxOf(), maxYOf())
    if (!sameSpan(preview, current.preview)) resizing.value = { id: current.id, preview }
  }

  function end(id: string, commit: boolean) {
    const current = resizing.value
    resizing.value = null
    if (!current || !commit) return
    apply(id, current.preview)
  }

  /** Tap on the grip: small → medium → large → small. */
  function cycle(id: string) {
    resizing.value = null
    apply(id, nextTileSize(opts.spanOf(id), maxOf(), maxYOf()))
  }

  /** Keyboard nudge on the focused grip. */
  function step(id: string, delta: { dx: number, dy: number }) {
    resizing.value = null
    apply(id, stepSpan(opts.spanOf(id), delta.dx, delta.dy, maxOf(), maxYOf()))
  }

  function dispose() {
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = null
  }

  return { resizing, justResized, spanFor, start, move, end, cycle, step, dispose }
}
