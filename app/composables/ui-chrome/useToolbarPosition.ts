// Which side of the header the toolbar tray hangs on. The toolbar no longer sits
// inline in the header row: it is a rounded tray attached under the bar (its top
// edge is the accent rule), anchored either left (just past the workspace rail)
// or right. Dragging the tray follows the pointer horizontally and snaps to the
// nearest side on release; the context menu can also set the side directly.
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage.

export type ToolbarSide = 'left' | 'right'

const STORAGE_KEY = 'nexow-toolbar-side'
const LEGACY_OFFSET_KEY = 'nexow-toolbar-offset' // pre-tray inline-slot offset
let _initialized = false

// Keep the tray inside the header's box while dragging.
const EDGE_PX = 4

export interface ToolbarPositionApi {
  side: Ref<ToolbarSide>
  setSide: (side: ToolbarSide) => void
  dragging: Ref<boolean>
  /** Live horizontal drag delta (px) applied as a transform while dragging. */
  dragDx: Ref<number>
  onPointerDown: (e: PointerEvent) => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('button, a, [role="button"], input, textarea, select, [data-no-toolbar-drag]')
}

function parseSide(raw: string | null): ToolbarSide {
  return raw === 'left' ? 'left' : 'right'
}

function build(): ToolbarPositionApi {
  const side = useState<ToolbarSide>(STORAGE_KEY, () => 'right')
  const dragging = ref(false)
  const dragDx = ref(0)

  let startX = 0
  let dxMin = 0
  let dxMax = 0
  let headerRect: DOMRect | null = null

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      side.value = parseSide(localStorage.getItem(STORAGE_KEY))
      localStorage.removeItem(LEGACY_OFFSET_KEY)
    }
    catch {}

    watch(side, (v) => {
      try { localStorage.setItem(STORAGE_KEY, v) }
      catch {}
    })
  }

  function setSide(next: ToolbarSide) {
    side.value = next
  }

  function onPointerDown(e: PointerEvent) {
    if (isInteractiveTarget(e.target)) return
    const el = e.currentTarget as HTMLElement
    const header = el.closest('header')
    if (!header) return
    dragging.value = true
    startX = e.clientX
    headerRect = header.getBoundingClientRect()
    const t = el.getBoundingClientRect()
    dxMin = (headerRect.left + EDGE_PX) - t.left
    dxMax = (headerRect.right - EDGE_PX) - t.right
    el.setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value) return
    dragDx.value = Math.max(dxMin, Math.min(dxMax, e.clientX - startX))
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging.value) return
    dragging.value = false
    const el = e.currentTarget as HTMLElement
    if (headerRect) {
      // Snap to whichever side the tray's centre ended up on. The rect includes
      // the live drag transform, so this is the visual drop position.
      const t = el.getBoundingClientRect()
      const trayCenter = (t.left + t.right) / 2
      const headerCenter = (headerRect.left + headerRect.right) / 2
      side.value = trayCenter < headerCenter ? 'left' : 'right'
    }
    dragDx.value = 0
    headerRect = null
    try { el.releasePointerCapture(e.pointerId) }
    catch {}
  }

  return {
    side,
    setSide,
    dragging,
    dragDx,
    onPointerDown,
    onPointerMove,
    onPointerUp
  }
}

function serverStub(): ToolbarPositionApi {
  const side = ref<ToolbarSide>('right')
  return {
    side,
    setSide: (v) => { side.value = v },
    dragging: ref(false),
    dragDx: ref(0),
    onPointerDown: () => {},
    onPointerMove: () => {},
    onPointerUp: () => {}
  }
}

let singleton: ToolbarPositionApi | null = null

export function useToolbarPosition(): ToolbarPositionApi {
  if (import.meta.server) return serverStub()
  if (!singleton) singleton = build()
  return singleton
}

/** Re-read the toolbar side from localStorage (after importBundle on account switch). */
export function reloadToolbarSide() {
  const state = useState<ToolbarSide>(STORAGE_KEY, () => 'right')
  if (!import.meta.client) return
  try {
    state.value = parseSide(localStorage.getItem(STORAGE_KEY))
  }
  catch {
    state.value = 'right'
  }
}
