// Header sidebar panel buttons: the strip of toggles at the right of the header
// (Copilot / Community / Marketplace / Widgets / Connectors / Settings / Account). Each button can be hidden/shown from the panel
// strip's right-click menu; open/close state lives in the individual panel
// composables, while this owns only the button catalogue, per-button visibility
// and the user's own left-to-right order (dragged in the strip, reset from the
// same right-click menu).
//
// Some surfaces that were panels of their own now live INSIDE another panel and
// are not in this catalogue at all (2026-11-01, to thin the strip): Kwami is a
// Copilot tab, Reputation an Account tab, Themes a Settings tab and Store a
// Marketplace view; Monitor followed on 2026-11-02 as Settings → Performance. Their
// composables (useKwamiPanel / useReputationPanel / useThemesPanel / useStorePanel /
// useMonitorPanel) open the host panel on the right tab.
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage
// load on the client + a deep watch that writes back.

import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

export interface PanelActionDef {
  id: string
  /** i18n key under `header.<labelKey>` — the button's name in the menu. */
  labelKey: string
  icon: string
  /** Literal name overriding the i18n key — custom panels carry the user's own
   *  widget title, which no locale file can know. */
  label?: string
  /** When false, the panel stays in the catalogue but has no header toggle. */
  headerButton?: boolean
  /** Pinned to the right END of the strip: it ignores the saved drag order and
   *  cannot be dragged or dropped onto. Account lives there — it is the one
   *  toggle that wears the signed-in avatar, and the corner is where every
   *  app keeps "you". The side-panel STACK still follows PANEL_ACTIONS order. */
  pinEnd?: boolean
  /** The full-page view of this panel in the app shell (see panelPages.ts). Every
   *  surface that links to a panel's page reads it here, never a literal. */
  path?: string
}

// Order here is the side-panel stack (left → right when several are open) and,
// for entries with a header toggle, the strip and the show/hide menu.
export const PANEL_ACTIONS: PanelActionDef[] = [
  // Copilot: the AI assistant — chat, history, skills, and the Kwami companion tab.
  { id: 'copilot', labelKey: 'copilot', icon: COPILOT_ICON, path: '/copilot' },
  // Account: you — profile, reputation, inbox, contacts, usage, notices, plans.
  { id: 'account', labelKey: 'account', icon: 'i-lucide-circle-user', pinEnd: true, path: '/account' },
  { id: 'community', labelKey: 'community', icon: COMMUNITY_ICON, path: '/community' },
  // Marketplace: the browsable catalogue of community-published widgets (used to
  // be a tab of the widgets panel), plus Store — YOUR side of it: listings,
  // purchases, royalties. Sits next to Community — one panel for the social feed,
  // one for the things people share.
  { id: 'marketplace', labelKey: 'marketplace', icon: 'i-lucide-store', path: '/marketplace' },
  // Widgets: your own widgets, groups and wires — between the community's
  // (Marketplace) and the data feeding them (Connectors).
  { id: 'library', labelKey: 'library', icon: 'i-lucide-box', path: '/widgets' },
  { id: 'connectors', labelKey: 'connectors', icon: 'i-lucide-plug', path: '/connectors' },
  // Settings: general, themes (the library + appearance editor), security,
  // devices, shortcuts and performance (the app's resource meter + backend fleet).
  { id: 'settings', labelKey: 'settings', icon: 'i-lucide-settings', path: '/settings' }
]

const STORAGE_KEY = 'nexow-panels-hidden'
const ORDER_KEY = 'nexow-panels-order'
let _initialized = false

export function usePanels() {
  // Map of hidden button ids → true. Default empty = every button visible.
  const hidden = useState<Record<string, boolean>>(STORAGE_KEY, () => ({}))
  // The user's own button order (ids, left → right), hidden buttons included so
  // showing one again puts it back where it was left. Empty = header catalogue order.
  const order = useState<string[]>(ORDER_KEY, () => [])

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) hidden.value = JSON.parse(saved)
    }
    catch {}

    try {
      const saved = localStorage.getItem(ORDER_KEY)
      const parsed = saved ? JSON.parse(saved) : null
      if (Array.isArray(parsed)) order.value = parsed.filter((id): id is string => typeof id === 'string')
    }
    catch {}

    watch(hidden, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })

    watch(order, (v) => {
      try { localStorage.setItem(ORDER_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })
  }

  // User-created custom panels ride the same strip/menu/stack machinery as the
  // static catalogue. PANEL_ACTIONS itself stays static ON PURPOSE — the deep-link
  // key set, shortcut defs and their coverage tests are pinned to it.
  const { panelDefs: customPanelDefs } = useCustomPanels()
  const allPanelDefs = computed<PanelActionDef[]>(() => [...PANEL_ACTIONS, ...customPanelDefs.value])
  // The strip and its menu only. Panels with headerButton: false stay reachable
  // everywhere else that reads PANEL_ACTIONS.
  const headerPanelDefs = computed(() => allPanelDefs.value.filter(a => a.headerButton !== false))

  function isVisible(id: string): boolean {
    return !hidden.value[id]
  }

  function toggle(id: string) {
    const next = { ...hidden.value }
    if (next[id]) delete next[id]
    else next[id] = true
    hidden.value = next
  }

  /** Every action def in strip order: the saved order first (ids that left the
   *  catalogue are dropped), then any panel shipped since, in its built-in spot —
   *  and the pinned-end panels after everything, whatever the saved order says. */
  const orderedPanels = computed<PanelActionDef[]>(() => {
    const defs = headerPanelDefs.value
    const free = defs.filter(a => !a.pinEnd)
    const pinned = defs.filter(a => a.pinEnd)
    if (!order.value.length) return [...free, ...pinned]
    const byId = new Map(free.map(a => [a.id, a]))
    const seen = new Set<string>()
    const out: PanelActionDef[] = []
    for (const id of order.value) {
      const def = byId.get(id)
      if (def && !seen.has(id)) {
        seen.add(id)
        out.push(def)
      }
    }
    for (const a of free) if (!seen.has(a.id)) out.push(a)
    return [...out, ...pinned]
  })

  /** Action defs currently visible, in strip order. */
  const visiblePanels = computed(() => orderedPanels.value.filter(a => isVisible(a.id)))

  /** True once the strip has been dragged out of its built-in order. */
  const customOrder = computed(() => order.value.length > 0)

  /** Drop `id` onto `overId`'s slot: dragging right lands past it, left lands
   *  before it — the usual list-reorder move. */
  function movePanel(id: string, overId: string) {
    if (id === overId) return
    // A pinned-end button neither moves nor takes a drop: it holds the corner.
    if (isPinned(id) || isPinned(overId)) return
    const ids = orderedPanels.value.filter(a => !a.pinEnd).map(a => a.id)
    const from = ids.indexOf(id)
    const to = ids.indexOf(overId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    order.value = ids
  }

  /** True for a toggle that holds the right end of the strip (see pinEnd). */
  function isPinned(id: string): boolean {
    return headerPanelDefs.value.some(a => a.id === id && a.pinEnd === true)
  }

  /** Back to the built-in order (and to following it as new panels ship). */
  function resetOrder() {
    order.value = []
  }

  return { hidden, isVisible, toggle, allPanelDefs, orderedPanels, visiblePanels, customOrder, movePanel, isPinned, resetOrder }
}
