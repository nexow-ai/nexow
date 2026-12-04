import { bootSplashUp } from '~/widgets/bootGate'
// Position of the toolbar tray as it docks around the canvas perimeter. The tray
// is no longer stuck under the header: it snaps to whichever of the four ring
// edges is nearest the pointer and slides along it —
//   - top    → hangs under the header, horizontal
//   - bottom → sits on the window's bottom, horizontal
//   - left   → hugs the workspace rail's right border, vertical
//   - right  → hugs the open panels' left border, vertical
// Orientation follows the edge (horizontal on top/bottom, vertical on left/right).
//
// The ring is measured live from the same layout inputs the chrome already tracks
// (rail docked width, open-panels width, viewport size) so opening a panel, docking
// the rail or resizing the window keeps the tray on its edge at the same fraction.
// `pos` is the 0..1 fraction of the travel along the current edge; `edge` names it.
//
// Persistence is DEVICE-LOCAL (localStorage only — not in SETTINGS_DOC_KEYS): a
// phone can keep the tray on the bottom while a desktop keeps it on the panel
// border without either device yanking the other. Fresh installs default to the
// right edge, vertically centered. Legacy values — a bare 0..1 number (the old
// under-header fraction) or the even older dock-side string — migrate to the top
// edge.

const STORAGE_KEY = 'nexow-toolbar-pos'
// In-memory only (never written to localStorage/sync): pairs with STORAGE_KEY's pos.
const EDGE_STATE_KEY = 'nexow-toolbar-edge'
// Pre-ring persistence: the inline-slot offset, then the two-anchor dock side.
const LEGACY_KEYS = ['nexow-toolbar-offset', 'nexow-toolbar-side'] as const

// Breathing room between the tray and the ring corners.
const EDGE_GAP = 6
// Fallback chrome bar size (1.5rem @ 16px root) until the first live measure.
const FALLBACK_BAR = 24

export type ToolbarEdge = 'top' | 'right' | 'bottom' | 'left'

export interface ToolbarPositionApi {
  /** Which ring edge the tray is docked to. */
  edge: Ref<ToolbarEdge>
  /** 0..1 fraction of the travel along the current edge. */
  pos: Ref<number>
  /** 'horizontal' on top/bottom, 'vertical' on left/right. */
  orientation: ComputedRef<'horizontal' | 'vertical'>
  /** Resolved fixed-position style; a mid-right fallback until the first measure. */
  style: ComputedRef<Record<string, string>>
  /** Where the tray runs along a HORIZONTAL edge (top/bottom), in layout px — null on a
   *  vertical edge or before the first measure. The dock reads it to lift only when the
   *  tray is actually underneath it. */
  span: ComputedRef<{ start: number; end: number } | null>
  dragging: Ref<boolean>
  /** Dock to a specific edge (context menu), keeping the along-edge fraction. */
  setEdge: (edge: ToolbarEdge) => void
  /** The draggable tray element — measured for its main-axis length. */
  reportTrayEl: (el: HTMLElement | null) => void
  onPointerDown: (e: PointerEvent) => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
}

const EDGES: ToolbarEdge[] = ['top', 'right', 'bottom', 'left']

function isEdge(v: unknown): v is ToolbarEdge {
  return typeof v === 'string' && (EDGES as string[]).includes(v)
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('button, a, [role="button"], input, textarea, select, [data-no-toolbar-drag]')
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

// Load the persisted { edge, pos }, migrating the two legacy shapes onto the top edge.
function readSaved(): { edge: ToolbarEdge, pos: number } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw != null) {
      if (raw.startsWith('{')) {
        const o = JSON.parse(raw) as { edge?: unknown, pos?: unknown }
        const edge = isEdge(o.edge) ? o.edge : 'right'
        const pos = clamp01(Number(o.pos))
        return { edge, pos: Number.isFinite(pos) ? pos : 0.5 }
      }
      const n = Number.parseFloat(raw)
      if (Number.isFinite(n)) return { edge: 'top', pos: clamp01(n) }
    }
    // Even older: the two-anchor dock side.
    const side = localStorage.getItem('nexow-toolbar-side')
    if (side === 'left') return { edge: 'top', pos: 0 }
  }
  catch {}
  return { edge: 'right', pos: 0.5 }
}

function persist(edge: ToolbarEdge, pos: number) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ edge, pos })) }
  catch {}
}

let _initialized = false

function build(): ToolbarPositionApi {
  const edge = useState<ToolbarEdge>(EDGE_STATE_KEY, () => 'right')
  const pos = useState<number>(STORAGE_KEY, () => 0.5)
  const dragging = ref(false)

  // Layout inputs — the same refs the chrome already tracks, so the ring stays live.
  const { openPanelsWidth, isPhone } = usePanelBehavior()
  const { railOpen, railAutoHide } = useWorkspaceRail()
  // Theme layout: the header may sit on the bottom edge and the rail on the right.
  const { headerBottom, railRight } = useChromeLayout()

  // The tray is fixed-positioned INSIDE the zoomed root, so every px we write is
  // multiplied by the UI zoom on its way to the screen while window.innerWidth /
  // clientX / getBoundingClientRect stay in unzoomed viewport px. The whole ring
  // therefore runs in LAYOUT px: divide anything the browser hands us. (Without
  // this, zooming in flings a right-docked tray clean off the window edge — CSS
  // zoom fires no resize, so nothing would ever bring it back.)
  const uiZoom = useUiZoomFactor()
  const visualVw = ref(0)
  const visualVh = ref(0)
  const vw = computed(() => visualVw.value / uiZoom.value)
  const vh = computed(() => visualVh.value / uiZoom.value)
  const barSize = ref(FALLBACK_BAR)
  const trayLen = ref(0) // measured main-axis length in the current orientation

  let trayEl: HTMLElement | null = null
  let observer: ResizeObserver | null = null

  const horizontal = computed(() => edge.value === 'top' || edge.value === 'bottom')
  const orientation = computed<'horizontal' | 'vertical'>(() =>
    horizontal.value ? 'horizontal' : 'vertical'
  )

  function measureBar() {
    if (typeof document === 'undefined') return
    const fs = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    barSize.value = Math.round(1.5 * fs)
  }

  function measure() {
    if (!trayEl) return
    const r = trayEl.getBoundingClientRect()
    trayLen.value = Math.round((horizontal.value ? r.width : r.height) / uiZoom.value)
  }

  if (import.meta.client && !_initialized) {
    _initialized = true
    const saved = readSaved()
    edge.value = saved.edge
    pos.value = saved.pos
    for (const key of LEGACY_KEYS) {
      try { localStorage.removeItem(key) }
      catch {}
    }

    watch([edge, pos], () => persist(edge.value, pos.value))

    const syncViewport = () => {
      visualVw.value = window.innerWidth
      visualVh.value = window.innerHeight
      measureBar()
    }
    syncViewport()
    window.addEventListener('resize', syncViewport)

    // Flipping between a horizontal and a vertical edge swaps the tray's main axis,
    // so its measured length changes — re-measure once the new layout has painted.
    watch(horizontal, () => nextTick(measure))
  }

  // ---- The perimeter ring (viewport coords) ---------------------------------
  // Match usePanelBehavior.dockedRailW: phones unmount the rail entirely
  // (AppWorkspace), and auto-hide collapses it out of the layout — either way
  // the left ring edge is the viewport, not a phantom bar-width inset.
  const railDockedW = computed(() => {
    if (isPhone.value) return 0
    return railOpen.value && !railAutoHide.value ? barSize.value : 0
  })
  const leftX = computed(() => (railRight.value ? 0 : railDockedW.value))
  // Keep at least a two-bar-wide ring so the tray always has somewhere to sit.
  const rightX = computed(() => Math.max(
    leftX.value + barSize.value * 2,
    vw.value - openPanelsWidth.value - (railRight.value ? railDockedW.value : 0)
  ))
  // The tray hangs just inside the header, on whichever edge the theme put it.
  const topY = computed(() => (headerBottom.value ? 0 : barSize.value))
  const bottomY = computed(() => (headerBottom.value ? vh.value - barSize.value : vh.value))

  const ready = computed(() => vw.value > 0 && vh.value > 0 && trayLen.value > 0)

  // Travel + resolved offset along the current edge's main axis.
  const spanStart = computed(() => (horizontal.value ? leftX.value : topY.value))
  const spanEnd = computed(() => (horizontal.value ? rightX.value : bottomY.value))
  const travel = computed(() =>
    Math.max(0, spanEnd.value - spanStart.value - trayLen.value - EDGE_GAP * 2)
  )
  const mainOffset = computed(() =>
    Math.round(spanStart.value + EDGE_GAP + clamp01(pos.value) * travel.value)
  )

  const span = computed(() =>
    ready.value && horizontal.value ? { start: mainOffset.value, end: mainOffset.value + trayLen.value } : null
  )

  const style = computed<Record<string, string>>(() => {
    // Until measured, approximate mid-right — matches the fresh-install default.
    // Avoid `transform` here: the dock uses Tailwind translate for show/hide.
    if (!ready.value) {
      const mid = vh.value > 0
        ? Math.round(Math.max(barSize.value, (vh.value - barSize.value) / 2))
        : barSize.value
      return { top: `${mid}px`, right: `${EDGE_GAP}px` }
    }
    const s: Record<string, string> = {}
    if (horizontal.value) {
      s.left = `${mainOffset.value}px`
      s.top = edge.value === 'top' ? `${topY.value}px` : `${Math.round(bottomY.value - barSize.value)}px`
    }
    else {
      s.top = `${mainOffset.value}px`
      s.left = edge.value === 'left' ? `${leftX.value}px` : `${Math.round(rightX.value - barSize.value)}px`
    }
    return s
  })

  // ---- Drag: snap to the nearest ring edge, ride it -------------------------
  let captured = false

  function onPointerDown(e: PointerEvent) {
    if (isInteractiveTarget(e.target)) return
    measure()
    dragging.value = true
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      captured = true
    }
    catch {}
    e.preventDefault()
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value) return
    const l = leftX.value
    const r = rightX.value
    const t = topY.value
    const b = bottomY.value
    if (r <= l || b <= t) return

    // Pointer coords arrive in unzoomed viewport px; the ring is layout px.
    const px = e.clientX / uiZoom.value
    const py = e.clientY / uiZoom.value
    // Distance from the pointer into each edge; the smallest wins (corners wrap).
    const dTop = py - t
    const dBottom = b - py
    const dLeft = px - l
    const dRight = r - px
    const min = Math.min(dTop, dBottom, dLeft, dRight)

    let next: ToolbarEdge
    if (min === dTop) next = 'top'
    else if (min === dBottom) next = 'bottom'
    else if (min === dLeft) next = 'left'
    else next = 'right'
    edge.value = next

    // Fraction along the chosen edge's full span (axis-independent, so it stays
    // stable across the orientation flip a corner crossing triggers).
    const frac = (next === 'top' || next === 'bottom')
      ? (px - l) / (r - l)
      : (py - t) / (b - t)
    pos.value = clamp01(frac)
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging.value) return
    dragging.value = false
    if (captured) {
      try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) }
      catch {}
      captured = false
    }
  }

  function setEdge(next: ToolbarEdge) {
    edge.value = next
  }

  function reportTrayEl(el: HTMLElement | null) {
    trayEl = el
    if (import.meta.client && typeof ResizeObserver !== 'undefined') {
      observer?.disconnect()
      observer = null
      if (trayEl) {
        // Observer-first: the first notification lands right after the next layout, where
        // the rect read is free. Measuring here as well forced a style and layout pass of
        // the half-built workspace during boot (76ms in a cold-boot trace), for a length
        // the observer reports a frame later anyway.
        observer = new ResizeObserver(measure)
        observer.observe(trayEl)
        if (bootSplashUp()) return
      }
    }
    measure()
  }

  return {
    edge,
    pos,
    orientation,
    style,
    span,
    dragging,
    setEdge,
    reportTrayEl,
    onPointerDown,
    onPointerMove,
    onPointerUp
  }
}

function serverStub(): ToolbarPositionApi {
  const edge = ref<ToolbarEdge>('right')
  const pos = ref(0.5)
  return {
    edge,
    pos,
    orientation: computed(() => 'vertical'),
    style: computed(() => ({ top: '50%', right: `${EDGE_GAP}px` })),
    span: computed(() => null),
    dragging: ref(false),
    setEdge: (e) => { edge.value = e },
    reportTrayEl: () => {},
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
  if (!import.meta.client) return
  const edge = useState<ToolbarEdge>(EDGE_STATE_KEY, () => 'right')
  const pos = useState<number>(STORAGE_KEY, () => 0.5)
  const saved = readSaved()
  edge.value = saved.edge
  pos.value = saved.pos
}
