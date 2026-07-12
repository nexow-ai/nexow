// Header sidebar panel buttons: the strip of toggles at the right of the header
// (Connectors / Library / Account / Community / Settings). Each button can be
// hidden/shown from the panel strip's right-click menu; open/close state lives in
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

// Order here is the order the buttons appear in the strip AND in the show/hide
// menu, so the menu always reads top-to-bottom like the strip.
export const PANEL_ACTIONS: PanelActionDef[] = [
  { id: 'connectors', labelKey: 'connectors', icon: 'i-lucide-plug' },
  { id: 'library', labelKey: 'library', icon: 'i-lucide-box' },
  // Bots sits right after Library. Signed-out users see the sign-in pitch inside
  // the panel (same as Account → Profile).
  { id: 'bots', labelKey: 'bots', icon: 'i-lucide-bot' },
  // Themes: user-created appearance themes (colors, fonts, radius, density, etc.)
  // that can be published to and installed from the community marketplace.
  { id: 'themes', labelKey: 'themes', icon: 'i-lucide-swatch-book' },
  // Copilot: the AI chat assistant (currently a "Coming soon" mock).
  { id: 'copilot', labelKey: 'copilot', icon: COPILOT_ICON },
  // Agents: richer AI entities carrying a harness (memory/skills/model/…), shown as
  // a radial. Local-first config for now; the Cloudflare Worker runtime is deferred.
  { id: 'agents', labelKey: 'agents', icon: AGENTS_ICON },
  { id: 'account', labelKey: 'account', icon: 'i-lucide-circle-user' },
  { id: 'community', labelKey: 'community', icon: 'i-lucide-users' },
  { id: 'settings', labelKey: 'settings', icon: 'i-lucide-settings' }
]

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
