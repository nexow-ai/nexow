// Cross-panel behavior driven by three user settings:
//   - panelSwitcher:  only one panel open at a time (opening one closes the rest);
//                     forced on + locked on small screens that can't fit two panels
//   - panelOverlay:   panels float over the dashboard instead of resizing it
//   - panelResizable: panels can be drag-resized (width persisted per panel)
//
// Open/close state itself still lives in the individual panel composables
// (useConnectionsPanel / useWidgetLibrary / useAccount / useCommunity /
// useSettings); this only coordinates them. Persistence reuses the idioms in
// usePersistedState.ts and the map-persist pattern in usePanels.ts. The switcher
// watch is wired once (module guard) the first time the composable mounts — call
// it from app.vue so it's always live.
import { PANEL_ACTIONS } from './usePanels'

const WIDTH_KEY = 'nexow-panels-width'
const MIN_WIDTH = 240
const MAX_WIDTH = 640

// Two panels can't sit side by side below this width, so the single-panel
// switcher is forced on (and its toggle locked) here.
const SMALL_SCREEN_QUERY = '(max-width: 767px)'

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
  account: 320,
  community: 320,
  settings: 320
}

let _switcherWired = false
let _widthInitialized = false

export function usePanelBehavior() {
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { botsOpen } = useBotsPanel()
  const { agentsOpen } = useAgentsPanel()
  const { copilotOpen } = useCopilotPanel()
  const { accountOpen } = useAccount()
  const { communityOpen } = useCommunity()
  const { settingsOpen } = useSettings()

  // id → its open ref (same ids as PANEL_ACTIONS).
  const openById: Record<string, Ref<boolean>> = {
    connectors: connectionsOpen,
    library: libraryOpen,
    bots: botsOpen,
    agents: agentsOpen,
    copilot: copilotOpen,
    account: accountOpen,
    community: communityOpen,
    settings: settingsOpen
  }

  const panelSwitcher = usePersistedBooleanState('nexow-panels-switcher', false)
  const panelOverlay = usePersistedBooleanState('nexow-panels-overlay', false)
  const panelResizable = usePersistedBooleanState('nexow-panels-resizable', false)

  // Per-panel width overrides { id → px }. Empty ⇒ fall back to DEFAULT_WIDTHS.
  const widths = useState<Record<string, number>>(WIDTH_KEY, () => ({}))
  if (import.meta.client && !_widthInitialized) {
    _widthInitialized = true
    try {
      const saved = localStorage.getItem(WIDTH_KEY)
      if (saved) widths.value = JSON.parse(saved)
    }
    catch {}

    // Debounce the write: a drag mutates the width on every pointermove, and a
    // synchronous localStorage.setItem per frame is what made resizing lag.
    let writeTimer: ReturnType<typeof setTimeout> | null = null
    watch(widths, (v) => {
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = setTimeout(() => {
        try { localStorage.setItem(WIDTH_KEY, JSON.stringify(v)) }
        catch {}
      }, 150)
    }, { deep: true })
  }

  // Open/close a panel by id (used by the panel-info right-click card's "Close").
  function setPanelOpen(id: string, value: boolean) {
    const openRef = openById[id]
    if (openRef) openRef.value = value
  }

  function widthFor(id: string): number {
    return widths.value[id] ?? DEFAULT_WIDTHS[id] ?? 320
  }

  function setWidth(id: string, px: number) {
    const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(px)))
    widths.value = { ...widths.value, [id]: clamped }
  }

  // True while a resize drag is in progress; panels read it to drop the width
  // transition so the edge tracks the pointer 1:1. In-memory only (not persisted).
  const isResizing = useState('nexow-panels-resizing', () => false)

  // Small screens force the switcher on and lock its toggle (see SMALL_SCREEN_QUERY).
  const isSmallScreen = useState('nexow-panels-small-screen', () => false)
  const switcherActive = computed(() => panelSwitcher.value || isSmallScreen.value)
  const switcherLocked = computed(() => isSmallScreen.value)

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
    }

    // A panel opening while the switcher is active closes the others. This watch
    // catches every open path (header buttons, shortcuts, openSettings deep-link).
    for (const id of Object.keys(openById)) {
      watch(openById[id]!, (open) => {
        if (open && switcherActive.value) closeOthers(id)
      })
    }

    // The switcher becoming active — toggled on, or a shrink to a small screen —
    // with several already open keeps the last (strip order).
    watch(switcherActive, (on) => {
      if (!on) return
      const openIds = PANEL_ACTIONS.map(a => a.id).filter(id => openById[id]?.value)
      if (openIds.length > 1) closeOthers(openIds[openIds.length - 1]!)
    })
  }

  return {
    panelSwitcher, panelOverlay, panelResizable,
    switcherActive, switcherLocked,
    widthFor, setWidth, setPanelOpen, isResizing
  }
}
