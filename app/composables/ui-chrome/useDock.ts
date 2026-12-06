// The bottom dock — the glassy, draggable quick-action pill (Copilot /
// Notifications / Messages) that replaced the fixed bottom-right button
// cluster. This composable owns geometry + configuration; shell/Dock.vue renders
// the pill, forwards the pointer events and hosts the right-click customize
// menu.
//
// Position model mirrors useToolbarPosition: `pos` is the fraction (0..1) of
// the available travel along the bottom edge, so the pill keeps its relative
// spot on resize and simply stays where it is dropped. The travel range is
// where the panel rules live:
//   - overlay mode: panels float ABOVE the dock (their stack is z-[70], the pill
//     z-[35]), so the pill may slide beneath them — full-width travel;
//   - push mode: panels are in-flow siblings also at z-[70], so the travel stops
//     at the open panel strip's left edge instead;
//   - small screens: centered and drag-disabled (like the forced switcher).
//
// Auto-hide (on by default, `nexow-dock-autohide`): after IDLE_COLLAPSE_MS
// without interaction the pill tucks itself into a single round puck, and
// hovering / focusing / tapping it brings the full pill back. The countdown is
// owned here (module-level timer, restarted by wake()); Dock.vue feeds it the
// reasons to stay open through hold() — pointer inside, keyboard focus, a
// drag in flight, an anchored popup or the customize menu.
//
// Persistence mirrors useToolbarPosition: useState + module guard +
// localStorage. These are per-ACCOUNT preferences, not per-device ones: all five
// keys are listed in SETTINGS_DOC_KEYS, so a write replicates through the
// localStorage mirror seam and `reloadDockPrefs()` (below) re-reads them when
// another device changes them.

const POS_KEY = 'nexow-dock-pos'
const ITEMS_KEY = 'nexow-dock-items'
const SIZE_KEY = 'nexow-dock-size'
const AUTOHIDE_KEY = 'nexow-dock-autohide'
const VISIBLE_KEY = 'nexow-dock-visible'

/** Whether the dock renders at all — the header's right-click menu owns this,
 *  next to "Show toolbar". Split out so the header doesn't pull in the dock's
 *  geometry just to read one flag. Device-local, like every other dock pref. */
export function useDockVisibility() {
  const dockVisible = usePersistedBooleanState(VISIBLE_KEY, true)
  function toggleDockVisible() {
    dockVisible.value = !dockVisible.value
  }
  return { dockVisible, toggleDockVisible }
}

/** Panel shortcuts the dock can host (same ids as PANEL_ACTIONS; they toggle
 *  their side panel and render on the dashboard route only, like the panels).
 *  Kwami / Reputation / Store / Themes left with their panels (2026-11-01),
 *  Monitor (2026-11-02) and Marketplace (2026-12-06) — they are tabs of Copilot /
 *  Account / Settings / Widgets now. */
export const DOCK_PANEL_ITEMS = [
  'account', 'community', 'library',
  'connectors', 'settings'
] as const

/** Everything the dock can show, in pill order: Copilot, Kwami's mic (the one tap
 *  that starts a hands-free voice session), the optional panel shortcuts, then the
 *  two popup bubbles. */
export const DOCK_ITEMS = [
  'copilot', 'kwami', ...DOCK_PANEL_ITEMS, 'notifications', 'messages'
] as const
export type DockItemId = (typeof DOCK_ITEMS)[number]

// Out of the box the pill shows the original bottom-right cluster plus the
// Community shortcut; the other panel shortcuts are opt-in via the right-click
// menu.
const DEFAULT_VISIBLE: ReadonlySet<DockItemId> = new Set(['copilot', 'kwami', 'community', 'notifications', 'messages'])

/** Button sizes the pill can render at (picked in the right-click menu). */
export const DOCK_SIZES = ['xs', 'sm', 'md', 'lg', 'xl'] as const
export type DockSize = (typeof DOCK_SIZES)[number]

function isDockSize(s: string): s is DockSize {
  return (DOCK_SIZES as readonly string[]).includes(s)
}

// Breathing room between the pill and the viewport / panel edges.
const EDGE_GAP = 12
// Pre-measure width guess so the first paint lands near the true corner spot
// (the component's ResizeObserver corrects it right after mount).
const DEFAULT_WIDTH = 160
// Collapsed footprint per size: the puck button (BUTTON_CLASSES in Dock.vue)
// plus a tight 3px ring and the 1px border on each side — deliberately less
// breathing room than the expanded pill's p-1.5, so the folded dock reads as a
// logo button rather than a blob with something in it. The component pins the
// puck at the matching `right-[3px]`, and squares the box off with the same
// number, so it is a true circle at every size. (Must stay 3px — `right-1` is
// 4px and leaves the mark a pixel left of center inside the border-box.) Known
// up front rather than measured, so the anchored edge stays put on the very
// frame the pill folds — a ResizeObserver correction lands a frame late and
// reads as a jump.
const COLLAPSED_WIDTHS: Record<DockSize, number> = {
  xs: 36, sm: 44, md: 52, lg: 56, xl: 64
}
/** Idle time before the pill folds into the puck. */
const IDLE_COLLAPSE_MS = 2500

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

// Pill background / grip only — the action buttons keep their clicks.
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('button:not([data-dock-grip]), a, [role="button"], input')
}

let _posInitialized = false
let _idleTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Does a toolbar on the window floor run UNDER the dock? `toolbar` is the tray's horizontal
 * extent (null while unmeasured — treated as underneath, so the first frame never stacks
 * one on the other); `dock` is the unfolded pill's. Closer than `gap` counts as under.
 */
export function toolbarUnderDock(
  toolbar: { start: number; end: number } | null,
  dock: { left: number; right: number },
  gap = 8
): boolean {
  if (!toolbar) return true
  return toolbar.start < dock.right + gap && toolbar.end > dock.left - gap
}

export function useDock() {
  const route = useRoute()
  const { overlayActive, openPanelsWidth } = usePanelBehavior()
  // Shared chrome state maintained by usePanelBehavior (same useState keys; its
  // resize/media listeners are wired once at the app root).
  const viewportW = useState('nexow-panels-viewport-w', () => 0)
  const isSmallScreen = useState('nexow-panels-small-screen', () => false)
  // The pill is fixed-positioned inside the zoomed root: its left/top px are
  // scaled on the way to the screen, pointer coords are not (see useUiZoomFactor).
  const uiZoom = useUiZoomFactor()

  /** 0 = docked left, 1 = docked right (default), anything between = free spot. */
  const pos = useState<number>(POS_KEY, () => 1)
  // Per-item visibility OVERRIDES ({ id → shown }); anything absent falls back
  // to DEFAULT_VISIBLE, so newly added items pick up their default for
  // everyone. Persisted like usePanels' nexow-panels-hidden record.
  const itemOverrides = useState<Partial<Record<DockItemId, boolean>>>(ITEMS_KEY, () => ({}))
  const size = usePersistedStringState<DockSize>(SIZE_KEY, 'sm', isDockSize)
  const autoHide = usePersistedBooleanState(AUTOHIDE_KEY, true)

  if (import.meta.client && !_posInitialized) {
    _posInitialized = true
    try {
      const saved = Number.parseFloat(localStorage.getItem(POS_KEY) ?? '')
      if (Number.isFinite(saved)) pos.value = clamp01(saved)
    }
    catch {}
    try {
      const saved = localStorage.getItem(ITEMS_KEY)
      if (saved) itemOverrides.value = JSON.parse(saved)
    }
    catch {}
    watch(itemOverrides, (v) => {
      try { localStorage.setItem(ITEMS_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })

    // Debounce the write: a drag mutates pos on every pointermove, and a
    // synchronous setItem per frame is what made panel resizing lag.
    let writeTimer: ReturnType<typeof setTimeout> | null = null
    watch(pos, (v) => {
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = setTimeout(() => {
        try { localStorage.setItem(POS_KEY, String(v)) }
        catch {}
      }, 150)
    })

    // The dock can paint before usePanelBehavior's onMounted viewport sync;
    // seed it so the pill doesn't flash at the left edge on boot.
    if (viewportW.value === 0) viewportW.value = Math.round(window.innerWidth / uiZoom.value)
  }

  // Unfolded pill width. The component measures its ITEM ROW (whose size is
  // content-driven either way) and adds the pill's chrome, so this stays right
  // as items toggle — and while folded, where the container's own width is the
  // puck's.
  const dockWidth = useState('nexow-dock-width', () => DEFAULT_WIDTH)
  const dragging = useState('nexow-dock-dragging', () => false)

  // ---- auto-hide ------------------------------------------------------------

  /** Folded into the single round puck. */
  const collapsed = useState('nexow-dock-collapsed', () => false)
  /** Something wants the pill open right now (hover, focus, drag, popup). */
  const held = useState('nexow-dock-held', () => false)

  function cancelIdle() {
    if (!_idleTimer) return
    clearTimeout(_idleTimer)
    _idleTimer = null
  }

  /** (Re)start the countdown. No-op while held open or with auto-hide off. */
  function armIdle() {
    cancelIdle()
    if (!import.meta.client || !autoHide.value || held.value) return
    _idleTimer = setTimeout(() => {
      _idleTimer = null
      if (!held.value) collapsed.value = true
    }, IDLE_COLLAPSE_MS)
  }

  /** Unfold the pill and restart the countdown (hover, tap, focus). */
  function wake() {
    collapsed.value = false
    armIdle()
  }

  /** Fold it now — the menu's "Minimize dock", checked. */
  function minimize() {
    collapsed.value = true
    cancelIdle()
  }

  function toggleMinimized() {
    if (collapsed.value) wake()
    else minimize()
  }

  /** Suspend the countdown while something is using the pill (pointer inside,
   *  open popup, drag, menu). Deliberately does NOT unfold: only a real wake
   *  does, so minimizing from the menu isn't undone the moment it closes. */
  function hold(on: boolean) {
    held.value = on
    if (on) cancelIdle()
    else armIdle()
  }

  /** Flip the preference; turning it off pins the pill open for good. */
  function toggleAutoHide() {
    autoHide.value = !autoHide.value
    if (autoHide.value) armIdle()
    else wake()
  }

  // ---- travel range ---------------------------------------------------------

  // Panels only render on the dashboard route; elsewhere their open flags must
  // not constrain the pill.
  const onDashboard = computed(() => route.path === '/')
  const reservedRight = computed(() =>
    onDashboard.value && !overlayActive.value ? openPanelsWidth.value : 0
  )
  /** On-screen footprint: the measured pill, or the puck while collapsed. */
  const renderedWidth = computed(() =>
    collapsed.value ? COLLAPSED_WIDTHS[size.value] : dockWidth.value
  )
  const travel = computed(() => Math.max(
    0,
    viewportW.value - reservedRight.value - renderedWidth.value - EDGE_GAP * 2
  ))

  /** Resolved left offset (px) of the pill. */
  const dockLeft = computed(() => {
    if (isSmallScreen.value) {
      return Math.max(EDGE_GAP, Math.round((viewportW.value - renderedWidth.value) / 2))
    }
    return Math.round(EDGE_GAP + clamp01(pos.value) * travel.value)
  })
  const dockRight = computed(() => dockLeft.value + renderedWidth.value)

  /**
   * Where the UNFOLDED pill runs, whether or not it is folded right now. The folded puck
   * always sits inside it (both ride the same fraction of their own travel), so a layout
   * decision keyed on this — the lift over a floor toolbar — holds still while the pill
   * folds and unfolds, instead of dropping the puck and jumping back up under the pointer.
   */
  const expandedSpan = computed(() => {
    const w = dockWidth.value
    if (isSmallScreen.value) {
      const left = Math.max(EDGE_GAP, Math.round((viewportW.value - w) / 2))
      return { left, right: left + w }
    }
    const room = Math.max(0, viewportW.value - reservedRight.value - w - EDGE_GAP * 2)
    const left = Math.round(EDGE_GAP + clamp01(pos.value) * room)
    return { left, right: left + w }
  })

  function setPos(next: number) {
    pos.value = clamp01(next)
  }

  /** Move by px along the travel (arrow-key nudges on the drag grip). */
  function nudge(deltaPx: number) {
    if (travel.value <= 0) return
    setPos(pos.value + deltaPx / travel.value)
  }

  function resetPosition() {
    pos.value = 1
  }

  // ---- drag (pointer capture on the pill, exactly like the toolbar tray) ----

  let startClientX = 0
  let startLeft = 0

  function onPointerDown(e: PointerEvent) {
    if (isSmallScreen.value) return
    if (isInteractiveTarget(e.target)) return
    e.preventDefault()
    startClientX = e.clientX
    startLeft = dockLeft.value
    dragging.value = true
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
    catch {}
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value || travel.value <= 0) return
    const nextLeft = startLeft + (e.clientX - startClientX) / uiZoom.value
    pos.value = clamp01((nextLeft - EDGE_GAP) / travel.value)
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging.value) return
    dragging.value = false
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) }
    catch {}
  }

  // ---- items ----------------------------------------------------------------

  function isItemVisible(id: DockItemId): boolean {
    return itemOverrides.value[id] ?? DEFAULT_VISIBLE.has(id)
  }

  const visibleItems = computed(() => DOCK_ITEMS.filter(id => isItemVisible(id)))

  /** Toggle a shortcut on/off; the last visible one can't be hidden. Overrides
   *  matching the default are dropped so the record stays minimal. */
  function toggleItem(id: DockItemId) {
    const shown = isItemVisible(id)
    if (shown && visibleItems.value.length <= 1) return
    const next = { ...itemOverrides.value }
    if (!shown === DEFAULT_VISIBLE.has(id)) delete next[id]
    else next[id] = !shown
    itemOverrides.value = next
  }

  /** Right inset (px) for a popup anchored to the pill. Prefers aligning the
   *  popup's right edge with the dock's, then shifts it so the card stays fully
   *  inside the viewport. Wide side panels can force the dock left — the popup
   *  then slides right (over the panels; the shells sit above the panel stack)
   *  rather than clipping past the left screen edge. `popupMaxW` is the CSS px
   *  cap (not rem — rem≠16px would desync the clamp from the rendered width). */
  function popupRight(popupMaxW: number): number {
    const vw = viewportW.value
    if (vw <= 0) return EDGE_GAP
    const w = Math.min(popupMaxW, Math.max(0, vw - EDGE_GAP * 2))
    if (w <= 0) return EDGE_GAP
    // Preferred: right edges match. Clamp the resulting left so neither side
    // leaves the viewport (EDGE_GAP breathing room on both ends).
    const preferredLeft = dockRight.value - w
    const minLeft = EDGE_GAP
    const maxLeft = Math.max(minLeft, vw - w - EDGE_GAP)
    const left = Math.min(Math.max(preferredLeft, minLeft), maxLeft)
    return Math.round(vw - left - w)
  }

  return {
    pos, size, dragging, dockWidth,
    isSmallScreen, viewportW,
    travel, dockLeft, dockRight, renderedWidth, expandedSpan,
    setPos, nudge, resetPosition,
    onPointerDown, onPointerMove, onPointerUp,
    visibleItems, isItemVisible, toggleItem,
    collapsed, autoHide, wake, minimize, toggleMinimized, hold,
    armIdle, cancelIdle, toggleAutoHide,
    popupRight
  }
}

/** Re-read dock prefs from localStorage (after importBundle on account switch). */
export function reloadDockPrefs() {
  if (!import.meta.client) return
  const pos = useState<number>(POS_KEY, () => 1)
  try {
    const saved = Number.parseFloat(localStorage.getItem(POS_KEY) ?? '')
    pos.value = Number.isFinite(saved) ? clamp01(saved) : 1
  }
  catch {
    pos.value = 1
  }
  const items = useState<Partial<Record<DockItemId, boolean>>>(ITEMS_KEY, () => ({}))
  try {
    const saved = localStorage.getItem(ITEMS_KEY)
    items.value = saved ? JSON.parse(saved) : {}
  }
  catch { items.value = {} }
  const size = useState<DockSize>(SIZE_KEY, () => 'sm')
  try {
    const saved = localStorage.getItem(SIZE_KEY)
    size.value = saved && isDockSize(saved) ? saved : 'sm'
  }
  catch { size.value = 'sm' }
  for (const [key, state] of [
    [AUTOHIDE_KEY, useState<boolean>(AUTOHIDE_KEY, () => true)],
    [VISIBLE_KEY, useState<boolean>(VISIBLE_KEY, () => true)]
  ] as const) {
    try {
      const saved = localStorage.getItem(key)
      state.value = saved != null ? saved === 'true' : true
    }
    catch { state.value = true }
  }
  // Show the incoming account its dock before it tucks away again.
  useState<boolean>('nexow-dock-collapsed', () => false).value = false
}
