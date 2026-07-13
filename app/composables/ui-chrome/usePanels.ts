// Header sidebar panel buttons: the strip of toggles at the right of the header
// (Account / Community / Copilot | Widgets / Bots / Agents | Connectors / Themes /
// Settings). Each button can be hidden/shown from the panel strip's right-click menu; open/close state lives in
// the individual panel composables, while this owns only the button catalogue +
// per-button visibility.
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage
// load on the client + a deep watch that writes back.

import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

export interface PanelActionDef {
  id: string
  /** i18n key under `header.<labelKey>` — the button's name in the menu. */
  labelKey: string
  icon: string
}

// Order here is the order the buttons appear in the strip, the show/hide menu, and
// the side-panel stack (left → right when several are open).
export const PANEL_ACTIONS: PanelActionDef[] = [
  { id: 'account', labelKey: 'account', icon: 'i-lucide-circle-user' },
  { id: 'community', labelKey: 'community', icon: 'i-lucide-users' },
  // Copilot: the AI chat assistant (currently a "Coming soon" mock).
  { id: 'copilot', labelKey: 'copilot', icon: COPILOT_ICON },
  { id: 'library', labelKey: 'library', icon: 'i-lucide-box' },
  // Bots sits right after Library. Signed-out users see the sign-in pitch inside
  // the panel (same as Account → Profile).
  { id: 'bots', labelKey: 'bots', icon: 'i-lucide-bot' },
  // Agents: richer AI entities carrying a harness (memory/skills/model/…), shown as
  // a radial. Local-first config for now; the Cloudflare Worker runtime is deferred.
  { id: 'agents', labelKey: 'agents', icon: AGENTS_ICON },
  { id: 'connectors', labelKey: 'connectors', icon: 'i-lucide-plug' },
  // Themes: user-created appearance themes (colors, fonts, radius, density, etc.)
  // that can be published to and installed from the community marketplace.
  { id: 'themes', labelKey: 'themes', icon: 'i-lucide-swatch-book' },
  { id: 'settings', labelKey: 'settings', icon: 'i-lucide-settings' }
]

/** Vertical separators between panel groups in the header strip (not in the menu). */
export type PanelDividerVariant = 'smart' | 'small'

/** Panel ids in each header group, in strip order. */
export const PANEL_GROUPS: string[][] = [
  ['account', 'community', 'copilot'],
  ['library', 'bots', 'agents'],
  ['connectors', 'themes', 'settings']
]

/** Divider variant inserted between consecutive visible groups. */
export const PANEL_GROUP_DIVIDERS: PanelDividerVariant[] = ['smart', 'small']

export function panelGroupIndex(id: string): number {
  return PANEL_GROUPS.findIndex(g => g.includes(id))
}

/** Panel id → side-panel root component tag (Nuxt auto-import). */
export const PANEL_STACK: Record<string, string> = {
  account: 'AccountPanel',
  community: 'CommunityPanel',
  copilot: 'CopilotPanel',
  library: 'LibraryPanel',
  bots: 'BotsPanel',
  agents: 'AgentsPanel',
  connectors: 'ConnectionsPanel',
  themes: 'ThemesPanel',
  settings: 'SettingsPanel'
}

const STORAGE_KEY = 'nexow-panels-hidden'
let _initialized = false

export function usePanels() {
  // Map of hidden button ids → true. Default empty = every button visible.
  const hidden = useState<Record<string, boolean>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) hidden.value = JSON.parse(saved)
    }
    catch {}

    watch(hidden, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })
  }

  function isVisible(id: string): boolean {
    return !hidden.value[id]
  }

  function toggle(id: string) {
    const next = { ...hidden.value }
    if (next[id]) delete next[id]
    else next[id] = true
    hidden.value = next
  }

  /** Action defs currently visible, in strip order. */
  const visiblePanels = computed(() => PANEL_ACTIONS.filter(a => isVisible(a.id)))

  return { hidden, isVisible, toggle, visiblePanels }
}
