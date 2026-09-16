// Cross-panel behavior driven by user settings:
//   - panelSwitcher:  only one panel open at a time (opening one closes the rest);
//                     forced on + locked on small screens that can't fit two panels
//   - panelOverlay:   panels float over the dashboard instead of resizing it;
//                     auto-forced (and locked) when several panels are open in push
//                     mode and would leave the header too narrow for the viewport
//   - panelResizable: panels can be drag-resized (width persisted per panel)
//   - panelSameSize:  resizing one panel writes that width to every panel
//   - open-order stack: when the open panels would extend past the viewport,
//     the most recently opened panel(s) close until everything fits
//
// Open/close state itself still lives in the individual panel composables
// (useConnectionsPanel / useWidgetLibrary / useAccount / useReputationPanel /
// useCommunity / useStorePanel / useSettings); this only coordinates them.
// Persistence reuses the idioms in usePersistedState.ts and the map-persist
// pattern in usePanels.ts.
//
// The coordination watches are wired once, into the effect scope of the FIRST caller
// (module guards below never reset). That scope MUST outlive the whole session, so the
// first caller has to be app.vue — the never-unmounting root. Do NOT let a route/boot-
// gated page (e.g. AppWorkspace, which mounts only on `/` while bootState==='ready') be
// the first caller: when it unmounts on navigation or an account switch the switcher /
// overflow / overlay watches are torn down and the guards block them from re-arming,
// silently breaking "one panel at a time." Other components may still call this for their
// own layout reads — app.vue just has to get there first.
import { PANEL_ACTIONS } from './usePanels'
import { isCustomPanelId } from '~/panels/customPanelStore'
import { backingStore } from '~/utils/persistence/windowScope'

// Panel column widths are per-window layout (see windowScope.ts) → backingStore routes
// WIDTH_KEY to sessionStorage so each monitor keeps its own panel sizes.
const WIDTH_KEY = 'nexow-panels-width'
const MIN_WIDTH = 240
// Wide enough for multi-column connector / marketplace card grids on desktop.
const MAX_WIDTH = 960

// Below this width we treat the viewport as a phone: two panels can't sit side by
// side, so the single-panel switcher is forced on (and its toggle locked); the
// workspace rail is hidden; and each panel spans the full viewport as an overlay.
const SMALL_SCREEN_QUERY = '(max-width: 767px)'

// Push mode shrinks the app column (header included) by the sum of open panel
// widths. Below this minimum the header can't collapse cleanly, so overlay is
// auto-enabled until enough panels close or the viewport widens.
const MIN_APP_COLUMN_W = 560

// Default panel widths (px), keyed by PANEL_ACTIONS id. Connectors is wider.
const DEFAULT_WIDTHS: Record<string, number> = {
  connectors: 384,
  library: 320,
  // Bots lead with a visual workflow hub — wider so the graph breathes.
  bots: 420,
  // Agents lead with a radial harness diagram — a touch wider so the orbit breathes.
  agents: 420,
  // Copilot is a chat surface — a touch wider so messages + attachments breathe.
  copilot: 380,
  // Kwami leads with a 3D stage over a column of sliders: the stage wants room to
  // read as a scene rather than a thumbnail, and the preset grid is two columns.
  kwami: 380,
  account: 320,
  // Reputation leads with a level medallion over a two-column badge wall — the
  // grid needs the same room the marketplace mosaic does to read as a grid.
  reputation: 380,
  community: 320,
  // Marketplace is a card MOSAIC, not a list: at 420 it opens on two columns, which
  // is the narrowest width where the grid reads as a grid.
  marketplace: 420,
  // Store is a ledger of rows carrying a price, a wallet and a date — narrower
  // than the catalogue, wider than a list.
  store: 380,
  themes: 320,
  // Monitor stacks three chart cards plus readout rows — same room Reputation's
  // grid gets, so the sparklines aren't slivers.
  monitor: 380,
  settings: 320
}

let _switcherWired = false
let _overlayWired = false
let _overflowWired = false
let _sameSizeWired = false
let _widthInitialized = false
// Panel id currently opening — preserved for width watchers in the same tick.
let _overflowKeepId: string | undefined

export function usePanelBehavior() {
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { botsOpen } = useBotsPanel()
  const { agentsOpen } = useAgentsPanel()
  const { copilotOpen } = useCopilotPanel()
  const { kwamiOpen } = useKwamiPanel()
  const { accountOpen } = useAccount()
  const { reputationOpen } = useReputationPanel()
  const { communityOpen } = useCommunity()
  const { marketplaceOpen } = useMarketplacePanel()
  const { storeOpen } = useStorePanel()
  const { themesOpen } = useThemesPanel()
  const { monitorOpen } = useMonitorPanel()
  const { settingsOpen } = useSettings()

  // User-created custom panels: no per-id composables — their open state is one
  // per-window map (see useCustomPanels). isPanelOpen/setPanelOpen below dispatch
  // on the id prefix so every consumer stays id-agnostic.
  const customPanels = useCustomPanels()

  // id → its open ref (same ids as PANEL_ACTIONS).
  const openById: Record<string, Ref<boolean>> = {
    connectors: connectionsOpen,
    library: libraryOpen,
    bots: botsOpen,
    agents: agentsOpen,
    copilot: copilotOpen,
    kwami: kwamiOpen,
    account: accountOpen,
    reputation: reputationOpen,
    community: communityOpen,
    marketplace: marketplaceOpen,
    store: storeOpen,
    themes: themesOpen,
    monitor: monitorOpen,
    settings: settingsOpen
  }

  const panelSwitcher = usePersistedBooleanState('nexow-panels-switcher', true)
  const panelOverlay = usePersistedBooleanState('nexow-panels-overlay', false)
  const panelResizable = usePersistedBooleanState('nexow-panels-resizable', true)
  const panelSameSize = usePersistedBooleanState('nexow-panels-same-size', false)

  // Per-panel width overrides { id → px }. Empty ⇒ fall back to DEFAULT_WIDTHS.
  const widths = useState<Record<string, number>>(WIDTH_KEY, () => ({}))
  if (import.meta.client && !_widthInitialized) {
    _widthInitialized = true
    try {
      const saved = backingStore(WIDTH_KEY)?.getItem(WIDTH_KEY)
      if (saved) widths.value = JSON.parse(saved)
    }
    catch {}

    // Debounce the write: a drag mutates the width on every pointermove, and a
    // synchronous storage.setItem per frame is what made resizing lag.
    let writeTimer: ReturnType<typeof setTimeout> | null = null
    watch(widths, (v) => {
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = setTimeout(() => {
        try { backingStore(WIDTH_KEY)?.setItem(WIDTH_KEY, JSON.stringify(v)) }
        catch {}
      }, 150)
    }, { deep: true })
  }

  // Open/close a panel by id (used by the panel-info right-click card's "Close").
  function setPanelOpen(id: string, value: boolean) {
    if (isCustomPanelId(id)) return customPanels.setOpen(id, value)
    const openRef = openById[id]
    if (openRef) openRef.value = value
  }

  function isPanelOpen(id: string): boolean {
    if (isCustomPanelId(id)) return customPanels.isOpen(id)
    return !!openById[id]?.value
  }

  /** Stored/default column width — never the phone full-viewport override. */
  function storedWidth(id: string): number {
    // Custom panels host a live widget — give them Copilot's room, not a list's.
    return widths.value[id] ?? DEFAULT_WIDTHS[id] ?? (isCustomPanelId(id) ? 380 : 320)
  }

  function widthFor(id: string): number {
    // Phones show one panel at a time as a full-viewport overlay (the rail is
    // hidden), so every panel spans the window width — ignore the stored/default
    // column widths (and never persist a viewport-derived width over them).
    if (isSmallScreen.value && viewportW.value > 0) return viewportW.value
    return storedWidth(id)
  }

  function applyWidthToAll(px: number) {
    const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(px)))
    const next: Record<string, number> = { ...widths.value }
    for (const a of PANEL_ACTIONS) next[a.id] = clamped
    for (const p of customPanels.panels.value) next[p.id] = clamped
    widths.value = next
  }

  function setWidth(id: string, px: number) {
    const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(px)))
    if (panelSameSize.value) {
      applyWidthToAll(clamped)
      return
    }
    widths.value = { ...widths.value, [id]: clamped }
  }

  // True while a resize drag is in progress; panels read it to drop the width
  // transition so the edge tracks the pointer 1:1. In-memory only (not persisted).
  const isResizing = useState('nexow-panels-resizing', () => false)

  // Small screens force the switcher on and lock its toggle (see SMALL_SCREEN_QUERY).
  const isSmallScreen = useState('nexow-panels-small-screen', () => false)
  const switcherActive = computed(() => panelSwitcher.value || isSmallScreen.value)
  const switcherLocked = computed(() => isSmallScreen.value)

  // Auto-overlay when push mode would leave the header too narrow. Modeled like
  // the small-screen switcher: a persisted pref + a forced override + a lock.
  // LAYOUT px, not window.innerWidth: panel columns, the rail inset and
  // MIN_APP_COLUMN_W are all CSS px inside the zoomed root, so the viewport they
  // are weighed against has to be measured in that space too (see useUiZoomFactor).
  const viewportW = useState('nexow-panels-viewport-w', () => 0)
  const uiZoom = useUiZoomFactor()
  const { railOpen, railAutoHide, railWidth } = useWorkspaceRail()

  const openPanelIds = computed(() => [
    ...PANEL_ACTIONS.map(a => a.id).filter(id => openById[id]?.value),
    ...customPanels.panels.value.map(p => p.id).filter(id => customPanels.isOpen(id))
  ])
  const openPanelsWidth = computed(() =>
    openPanelIds.value.reduce((sum, id) => sum + widthFor(id), 0)
  )
  const pushAppColumnW = computed(() =>
    Math.max(0, viewportW.value - dockedRailW() - openPanelsWidth.value)
  )
  const overlayForced = computed(() =>
    viewportW.value > 0
    && !switcherActive.value
    && !panelOverlay.value
    && openPanelIds.value.length >= 2
    && pushAppColumnW.value < MIN_APP_COLUMN_W
  )
  // Phones always float the (single, full-width) panel over the canvas so the
  // header stays put and the panel never shrinks the app column to nothing.
  const overlayActive = computed(() => panelOverlay.value || overlayForced.value || isSmallScreen.value)
  const overlayLocked = computed(() => overlayForced.value || isSmallScreen.value)

  // Most-recently-opened last — used to evict panels when the strip overflows.
  const openOrder = useState<string[]>('nexow-panels-open-order', () => [])

  function dockedRailW() {
    // The rail is hidden entirely on phones (see AppWorkspace), so it claims no width.
    if (isSmallScreen.value) return 0
    // Measured, not a constant: the rail grows past its 24px of chrome when its
    // squares are set to print workspace names (see useWorkspaceRail).
    return railOpen.value && !railAutoHide.value ? railWidth.value : 0
  }

  function maxPanelsWidth(): number {
    if (viewportW.value <= 0) return Infinity
    const rail = dockedRailW()
    if (overlayActive.value) return Math.max(MIN_WIDTH, viewportW.value - rail)
    return Math.max(MIN_WIDTH, viewportW.value - rail - MIN_APP_COLUMN_W)
  }

  function syncOpenOrder() {
    const open = openPanelIds.value
    const kept = openOrder.value.filter(id => open.includes(id))
    for (const id of open) {
      if (!kept.includes(id)) kept.push(id)
    }
    openOrder.value = kept
  }

  function enforcePanelFit(keepId?: string) {
    if (viewportW.value <= 0) return
    // Phones run a single full-width overlay panel — nothing to clamp or evict, and
    // we must not persist a viewport-derived width over the user's desktop columns.
    if (isSmallScreen.value) return

    syncOpenOrder()
    const maxW = maxPanelsWidth()

    if (switcherActive.value) {
      const open = openPanelIds.value
      if (open.length === 1) {
        const id = open[0]!
        const w = widthFor(id)
        if (w > maxW) setWidth(id, maxW)
      }
      return
    }

    if (isResizing.value) return

    let total = openPanelsWidth.value
    if (total <= maxW) return

    const evictOrder = [...openOrder.value].reverse().filter(id => id !== keepId)
    for (const id of evictOrder) {
      if (total <= maxW) break
      if (!isPanelOpen(id)) continue
      setPanelOpen(id, false)
      total -= widthFor(id)
    }
  }

  if (import.meta.client && !_overlayWired) {
    _overlayWired = true

    const syncViewport = () => { viewportW.value = Math.round(window.innerWidth / uiZoom.value) }
    onMounted(syncViewport)
    window.addEventListener('resize', syncViewport)
    // CSS zoom resizes the layout without resizing the window, so the resize
    // listener never fires for it — re-run off the factor itself.
    watch(uiZoom, syncViewport)
  }

  // Switcher coordination — wired once, globally.
  if (import.meta.client && !_switcherWired) {
    _switcherWired = true

    // Track viewport width so `isSmallScreen` (and the forced switcher) stays
    // current. Seed in onMounted to avoid a hydration mismatch on the toggle.
    const mq = window.matchMedia(SMALL_SCREEN_QUERY)
    const syncSmallScreen = () => { isSmallScreen.value = mq.matches }
    onMounted(syncSmallScreen)
    mq.addEventListener('change', syncSmallScreen)

    const closeOthers = (keepId: string) => {
      for (const id of Object.keys(openById)) {
        if (id !== keepId && openById[id]!.value) openById[id]!.value = false
      }
      for (const p of customPanels.panels.value) {
        if (p.id !== keepId && customPanels.isOpen(p.id)) customPanels.setOpen(p.id, false)
      }
    }

    // A panel opening while the switcher is active closes the others. This watch
    // catches every open path (header buttons, shortcuts, openSettings deep-link).
    for (const id of Object.keys(openById)) {
      watch(openById[id]!, (open) => {
        if (open && switcherActive.value) closeOthers(id)
      })
    }

    // Custom panels have no per-id refs — one watch over the shared map spots any
    // of them opening, whenever it was created (a panel born mid-session needs no
    // late wiring).
    watch(() => ({ ...customPanels.openMap.value }), (now, before) => {
      if (!switcherActive.value) return
      for (const id of Object.keys(now)) {
        if (now[id] && !before?.[id]) closeOthers(id)
      }
    })

    // The switcher becoming active — toggled on, or a shrink to a small screen —
    // with several already open keeps the last (strip order).
    watch(switcherActive, (on) => {
      if (!on) return
      const openIds = openPanelIds.value
      if (openIds.length > 1) closeOthers(openIds[openIds.length - 1]!)
    })
  }

  // Overflow guard — wired once, globally.
  if (import.meta.client && !_overflowWired) {
    _overflowWired = true

    for (const id of Object.keys(openById)) {
      watch(openById[id]!, (open, wasOpen) => {
        if (open && !wasOpen) {
          openOrder.value = [...openOrder.value.filter(x => x !== id), id]
          enforcePanelFit(id)
        }
        else if (!open && wasOpen) {
          openOrder.value = openOrder.value.filter(x => x !== id)
        }
      })
    }

    // The custom-panel twin of the loop above, diffed off the shared open map.
    watch(() => ({ ...customPanels.openMap.value }), (now, before) => {
      for (const id of new Set([...Object.keys(before ?? {}), ...Object.keys(now)])) {
        const open = !!now[id]
        const wasOpen = !!before?.[id]
        if (open && !wasOpen) {
          openOrder.value = [...openOrder.value.filter(x => x !== id), id]
          enforcePanelFit(id)
        }
        else if (!open && wasOpen) {
          openOrder.value = openOrder.value.filter(x => x !== id)
        }
      }
    })

    watch([viewportW, overlayActive, () => railOpen.value, () => railAutoHide.value], () => {
      enforcePanelFit()
    })

    watch(widths, () => {
      if (!isResizing.value) enforcePanelFit()
    }, { deep: true })

    watch(isResizing, (resizing, was) => {
      if (was && !resizing) enforcePanelFit()
    })
  }

  // Same-size: when the pref turns on (toggle or remote apply), equalize every
  // panel to the most recently opened column — or library's stored width if none.
  if (import.meta.client && !_sameSizeWired) {
    _sameSizeWired = true
    watch(panelSameSize, (on) => {
      if (!on) return
      const refId = openOrder.value[openOrder.value.length - 1]
        ?? openPanelIds.value[openPanelIds.value.length - 1]
        ?? 'library'
      applyWidthToAll(storedWidth(refId))
    })
  }

  return {
    panelSwitcher, panelOverlay, panelResizable, panelSameSize,
    switcherActive, switcherLocked,
    overlayActive, overlayLocked,
    openPanelsWidth,
    isPhone: isSmallScreen,
    widthFor, setWidth, setPanelOpen, isPanelOpen, isResizing
  }
}
