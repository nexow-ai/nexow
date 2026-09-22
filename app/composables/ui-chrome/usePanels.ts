// Header sidebar panel buttons: the strip of toggles at the right of the header
// (Widgets / Bots / Agents / Copilot / Account / Reputation / Community /
// Marketplace / Store / Connectors / Themes / Settings). Each button can be
// hidden/shown from the panel strip's right-click menu; open/close state lives in
// the individual panel composables, while this owns only the button catalogue,
// per-button visibility and the user's own left-to-right order (dragged in the
// strip, reset from the same right-click menu).
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage
// load on the client + a deep watch that writes back.

import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { KWAMI_ICON } from '~/composables/ui-chrome/useKwamiPanel'

export interface PanelActionDef {
  id: string
  /** i18n key under `header.<labelKey>` — the button's name in the menu. */
  labelKey: string
  icon: string
  /** Literal name overriding the i18n key — custom panels carry the user's own
   *  widget title, which no locale file can know. */
  label?: string
}

// Order here is the order the buttons appear in the strip, the show/hide menu, and
// the side-panel stack (left → right when several are open).
export const PANEL_ACTIONS: PanelActionDef[] = [
  { id: 'library', labelKey: 'library', icon: 'i-lucide-box' },
  // Bots sits right after Library. Signed-out users see the sign-in pitch inside
  // the panel (same as Account → Profile).
  { id: 'bots', labelKey: 'bots', icon: 'i-lucide-bot' },
  // Agents: richer AI entities carrying a harness (memory/skills/model/…), shown as
  // a radial. Local-first config for now; the Cloudflare Worker runtime is deferred.
  { id: 'agents', labelKey: 'agents', icon: AGENTS_ICON },
  // Copilot: the AI chat assistant (currently a "Coming soon" mock).
  { id: 'copilot', labelKey: 'copilot', icon: COPILOT_ICON },
  // Kwami: the 3D companion from the npm `kwami` library — a live blob you shape
  // from the panel. Sits with the other AI surfaces rather than with the system
  // ones; it is a presence, not a readout.
  { id: 'kwami', labelKey: 'kwami', icon: KWAMI_ICON },
  { id: 'account', labelKey: 'account', icon: 'i-lucide-circle-user' },
  // Reputation: your points, level and badge wall. Sits next to Account — it is
  // still about you, it just outgrew being a tab of the account sheet.
  { id: 'reputation', labelKey: 'reputation', icon: 'i-lucide-award' },
  { id: 'community', labelKey: 'community', icon: COMMUNITY_ICON },
  // Marketplace: the browsable catalogue of community-published widgets (used to
  // be a tab of the widgets panel). Sits next to Community — one panel for the
  // social feed, one for the things people share.
  { id: 'marketplace', labelKey: 'marketplace', icon: 'i-lucide-store' },
  // Store: YOUR side of the marketplace — listings, purchases, royalties. Next
  // to the catalogue so the two can be open side by side, and deliberately not
  // the same icon: a shopfront you browse vs. the bag you carry out of it.
  { id: 'store', labelKey: 'store', icon: 'i-lucide-shopping-bag' },
  { id: 'connectors', labelKey: 'connectors', icon: 'i-lucide-plug' },
  // Themes: user-created appearance themes (colors, fonts, radius, density, etc.)
  // that can be published to and installed from the community marketplace.
  { id: 'themes', labelKey: 'themes', icon: 'i-lucide-swatch-book' },
  // Monitor: real-time consumption of the app and the dashboard (main-thread
  // load, memory, network, per-widget breakdown). Next to Settings — it is a
  // system surface, not a content one.
  { id: 'monitor', labelKey: 'monitor', icon: 'i-lucide-activity' },
  { id: 'settings', labelKey: 'settings', icon: 'i-lucide-settings' }
]

const STORAGE_KEY = 'nexow-panels-hidden'
const ORDER_KEY = 'nexow-panels-order'
let _initialized = false

export function usePanels() {
  // Map of hidden button ids → true. Default empty = every button visible.
  const hidden = useState<Record<string, boolean>>(STORAGE_KEY, () => ({}))
  // The user's own button order (ids, left → right), hidden buttons included so
  // showing one again puts it back where it was left. Empty = PANEL_ACTIONS order.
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
   *  catalogue are dropped), then any panel shipped since, in its built-in spot. */
  const orderedPanels = computed<PanelActionDef[]>(() => {
    const defs = allPanelDefs.value
    if (!order.value.length) return defs
    const byId = new Map(defs.map(a => [a.id, a]))
    const seen = new Set<string>()
    const out: PanelActionDef[] = []
    for (const id of order.value) {
      const def = byId.get(id)
      if (def && !seen.has(id)) {
        seen.add(id)
        out.push(def)
      }
    }
    for (const a of defs) if (!seen.has(a.id)) out.push(a)
    return out
  })

  /** Action defs currently visible, in strip order. */
  const visiblePanels = computed(() => orderedPanels.value.filter(a => isVisible(a.id)))

  /** True once the strip has been dragged out of its built-in order. */
  const customOrder = computed(() => order.value.length > 0)

  /** Drop `id` onto `overId`'s slot: dragging right lands past it, left lands
   *  before it — the usual list-reorder move. */
  function movePanel(id: string, overId: string) {
    if (id === overId) return
    const ids = orderedPanels.value.map(a => a.id)
    const from = ids.indexOf(id)
    const to = ids.indexOf(overId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    order.value = ids
  }

  /** Back to the built-in order (and to following it as new panels ship). */
  function resetOrder() {
    order.value = []
  }

  return { hidden, isVisible, toggle, allPanelDefs, orderedPanels, visiblePanels, customOrder, movePanel, resetOrder }
}
