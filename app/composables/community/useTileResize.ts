// Shared drag state for span-grid tile resizing (the Explore mosaic and
// moodboards). The host wires a TileResizeGrip per tile: `start` measures the
// tile and seeds the preview, `move` snaps the dragged size live (the dense
// grid reflows in place), `end` commits through the host callback. The preview
// span is what the host should RENDER for the resizing tile.

import { sameSpan, snapSpan, type TileSpan, type TileUnit } from '~/utils/community/tileSpan'

export function useTileResize(opts: {
  /** The tile's committed span (what the grid renders when not resizing). */
  spanOf: (id: string) => TileSpan
  /** Persist a committed span change. */
  commit: (id: string, span: TileSpan) => void
  /** CSS selector resolving the grip's tile root via closest(). */
  tileSelector: string
  gapPx?: number
}) {
  const gap = opts.gapPx ?? 2

  const resizing = ref<{ id: string, preview: TileSpan } | null>(null)
  /** Briefly set after a commit so the host can pulse the tile. */
  const justResized = ref<string | null>(null)
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let dragUnit: TileUnit = { w: 0, h: 0 }
  let dragBase = { w: 0, h: 0 }

  function spanFor(id: string): TileSpan {
    if (resizing.value?.id === id) return resizing.value.preview
    return opts.spanOf(id)
  }

  function start(id: string, origin: HTMLElement) {
    const tile = origin.closest(opts.tileSelector)
    if (!(tile instanceof HTMLElement)) return
    const rect = tile.getBoundingClientRect()
    const span = opts.spanOf(id)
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
    const preview = snapSpan(dragBase.w + delta.dx, dragBase.h + delta.dy, dragUnit, gap)
    if (!sameSpan(preview, current.preview)) resizing.value = { id: current.id, preview }
  }

  function end(id: string, commit: boolean) {
    const current = resizing.value
    resizing.value = null
    if (!current || !commit) return
    if (sameSpan(current.preview, opts.spanOf(id))) return
    opts.commit(id, current.preview)
    justResized.value = id
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      justResized.value = null
      settleTimer = null
    }, 500)
  }

  function dispose() {
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = null
  }

  return { resizing, justResized, spanFor, start, move, end, dispose }
}
