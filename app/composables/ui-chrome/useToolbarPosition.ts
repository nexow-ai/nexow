// Horizontal position of the toolbar tray hanging under the header. The tray can
// sit anywhere along the bar: `pos` is the fraction (0..1) of the available
// travel between the left inset (just past the workspace rail) and the right
// inset (the header's trailing edge, pushed in by floating panels in overlay
// mode). Dragging tracks the pointer 1:1 and the tray simply stays where it is
// dropped; the context menu's dock items jump to the extremes (0 / 1).
//
// The resolved `x` (left px) comes from live header/tray measurements via
// ResizeObservers, so the fraction keeps the tray's relative spot on resize.
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage.

const STORAGE_KEY = 'nexow-toolbar-pos'
// Pre-tray persistence: the inline-slot offset, then the two-anchor dock side.
const LEGACY_KEYS = ['nexow-toolbar-offset', 'nexow-toolbar-side'] as const

// Breathing room between the tray and the chrome around it.
const EDGE_GAP = 6

export interface ToolbarPositionApi {
  /** 0 = docked left, 1 = docked right, anything between = free position. */
  pos: Ref<number>
  /** Resolved left offset in px; null until the first client measure. */
  x: ComputedRef<number | null>
  dragging: Ref<boolean>
  setPos: (pos: number) => void
  /** Extra right inset (px) — floating panels in overlay mode. */
  setRightShift: (px: number) => void
  reportEls: (els: { header?: HTMLElement | null, tray?: HTMLElement | null }) => void
  onPointerDown: (e: PointerEvent) => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('button, a, [role="button"], input, textarea, select, [data-no-toolbar-drag]')
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

function parsePos(raw: string | null): number | null {
  if (raw == null) return null
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? clamp01(n) : null
}

let _initialized = false

function build(): ToolbarPositionApi {
  const pos = useState<number>(STORAGE_KEY, () => 1)
  const dragging = ref(false)

  const headerW = ref(0)
  const trayW = ref(0)
  const trayH = ref(0) // == the chrome bar size; doubles as the left inset base
  const rightShift = ref(0)

  let headerEl: HTMLElement | null = null
  let trayEl: HTMLElement | null = null
  let observer: ResizeObserver | null = null
  let startClientX = 0
  let startX = 0

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = parsePos(localStorage.getItem(STORAGE_KEY))
      if (saved != null) {
        pos.value = saved
      }
      else {
        // One-shot migration from the two-anchor model.
        const side = localStorage.getItem('nexow-toolbar-side')
        if (side === 'left') pos.value = 0
      }
      for (const key of LEGACY_KEYS) localStorage.removeItem(key)
    }
    catch {}

    watch(pos, (v) => {
      try { localStorage.setItem(STORAGE_KEY, String(v)) }
      catch {}
    })
  }

  function measure() {
    if (headerEl) headerW.value = Math.round(headerEl.clientWidth)
    if (trayEl) {
      const r = trayEl.getBoundingClientRect()
      trayW.value = Math.round(r.width)
      trayH.value = Math.round(r.height)
    }
  }

  // The rail is one bar-size wide, so the left bound clears its corner arc.
  const leftInset = computed(() => trayH.value + EDGE_GAP)
  const travel = computed(() => Math.max(
    0,
    headerW.value - trayW.value - leftInset.value - EDGE_GAP - rightShift.value
  ))

  const x = computed<number | null>(() => {
    if (!headerW.value || !trayW.value) return null
    return Math.round(leftInset.value + clamp01(pos.value) * travel.value)
  })

  function reportEls(els: { header?: HTMLElement | null, tray?: HTMLElement | null }) {
    if (els.header !== undefined) headerEl = els.header
    if (els.tray !== undefined) trayEl = els.tray
    if (import.meta.client && typeof ResizeObserver !== 'undefined') {
      observer?.disconnect()
      observer = null
      if (headerEl || trayEl) {
        observer = new ResizeObserver(measure)
        if (headerEl) observer.observe(headerEl)
        if (trayEl) observer.observe(trayEl)
      }
    }
    measure()
  }

  function setPos(next: number) {
    pos.value = clamp01(next)
  }

  function setRightShift(px: number) {
    rightShift.value = Math.max(0, px)
  }

  function onPointerDown(e: PointerEvent) {
    if (isInteractiveTarget(e.target)) return
    measure()
    if (x.value == null) return
    dragging.value = true
    startClientX = e.clientX
    startX = x.value
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value) return
    if (travel.value <= 0) return
    const nextX = startX + (e.clientX - startClientX)
    pos.value = clamp01((nextX - leftInset.value) / travel.value)
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging.value) return
    dragging.value = false
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) }
    catch {}
  }

  return {
    pos,
    x,
    dragging,
    setPos,
    setRightShift,
    reportEls,
    onPointerDown,
    onPointerMove,
    onPointerUp
  }
}

function serverStub(): ToolbarPositionApi {
  const pos = ref(1)
  return {
    pos,
    x: computed(() => null),
    dragging: ref(false),
    setPos: (v) => { pos.value = clamp01(v) },
    setRightShift: () => {},
    reportEls: () => {},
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

/** Re-read the toolbar position from localStorage (after importBundle on account switch). */
export function reloadToolbarPos() {
  const state = useState<number>(STORAGE_KEY, () => 1)
  if (!import.meta.client) return
  try {
    state.value = parsePos(localStorage.getItem(STORAGE_KEY)) ?? 1
  }
  catch {
    state.value = 1
  }
}
