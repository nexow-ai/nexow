export interface ShortcutDef {
  id: string
  label: string
  group: string
  defaultCombo: string
}

export const SHORTCUT_GROUPS = ['General', 'Widgets', 'Screens', 'Panels', 'Copilot'] as const

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'undo', label: 'Undo', group: 'General', defaultCombo: 'meta_z' },
  { id: 'redo', label: 'Redo', group: 'General', defaultCombo: 'meta_shift_z' },
  { id: 'toggle-color-mode', label: 'Toggle color mode', group: 'General', defaultCombo: 'meta_shift_d' },
  { id: 'toggle-lock', label: 'Lock / unlock dashboard', group: 'General', defaultCombo: 'shift_l' },
  { id: 'toggle-header-autohide', label: 'Autohide the header', group: 'General', defaultCombo: 'shift_h' },
  { id: 'toggle-workspace-autohide', label: 'Autohide the workspace sidebar', group: 'General', defaultCombo: 'shift_w' },
  { id: 'toggle-toolbar', label: 'Show toolbar', group: 'General', defaultCombo: 'shift_u' },
  { id: 'lock-app', label: 'Lock the app', group: 'General', defaultCombo: 'meta_shift_l' },
  { id: 'find-widget', label: 'Find a widget', group: 'General', defaultCombo: 'meta_k' },

  { id: 'add-widget', label: 'Add widget', group: 'Widgets', defaultCombo: 'shift_n' },
  { id: 'toggle-edit', label: 'Toggle prompt editor', group: 'Widgets', defaultCombo: 'shift_e' },
  { id: 'toggle-widget-lock', label: 'Lock / unlock widget', group: 'Widgets', defaultCombo: 'alt_l' },
  { id: 'toggle-tile', label: 'Collapse / open tile', group: 'Widgets', defaultCombo: 'shift_o' },
  { id: 'minimize-widget', label: 'Minimize widget', group: 'Widgets', defaultCombo: 'alt_s' },
  { id: 'toggle-maximize', label: 'Maximize / restore', group: 'Widgets', defaultCombo: 'meta_f' },
  { id: 'toggle-widget-fullscreen', label: 'Full screen / restore', group: 'Widgets', defaultCombo: 'shift_f' },
  { id: 'toggle-header', label: 'Toggle header', group: 'Widgets', defaultCombo: 'meta_h' },
  { id: 'remove-widget', label: 'Close widget', group: 'Widgets', defaultCombo: 'backspace' },
  { id: 'deselect-widget', label: 'Deselect widget', group: 'Widgets', defaultCombo: 'escape' },

  { id: 'add-screen', label: 'Add screen', group: 'Screens', defaultCombo: 'alt_t' },
  // The plus/minus/0 keys themselves — not Alt or Shift. Ctrl +/−/0 is page
  // zoom (useUiZoom). On US layouts `+` is Shift+= (twins); on Spanish + and
  // − are unshifted keys. matchesEvent also matches the physical code so
  // Shift+plus (Spanish `*`) still fires.
  { id: 'canvas-zoom-in', label: 'Zoom canvas in', group: 'Screens', defaultCombo: '+' },
  { id: 'canvas-zoom-out', label: 'Zoom canvas out', group: 'Screens', defaultCombo: '-' },
  { id: 'canvas-zoom-reset', label: 'Reset canvas zoom', group: 'Screens', defaultCombo: '0' },
  { id: 'prev-screen', label: 'Previous screen', group: 'Screens', defaultCombo: 'meta_arrowleft' },
  { id: 'next-screen', label: 'Next screen', group: 'Screens', defaultCombo: 'meta_arrowright' },

  { id: 'toggle-connectors', label: 'Connectors', group: 'Panels', defaultCombo: 'shift_p' },
  { id: 'toggle-library', label: 'Widgets', group: 'Panels', defaultCombo: 'shift_b' },
  { id: 'toggle-copilot', label: 'Copilot', group: 'Panels', defaultCombo: 'shift_i' },
  { id: 'toggle-kwami', label: 'Nexow', group: 'Panels', defaultCombo: 'shift_k' },
  { id: 'toggle-account', label: 'Account', group: 'Panels', defaultCombo: 'shift_a' },
  { id: 'toggle-reputation', label: 'Reputation', group: 'Panels', defaultCombo: 'shift_r' },
  { id: 'toggle-community', label: 'Community', group: 'Panels', defaultCombo: 'shift_c' },
  { id: 'toggle-marketplace', label: 'Marketplace', group: 'Panels', defaultCombo: 'alt_m' },
  { id: 'toggle-store', label: 'Store', group: 'Panels', defaultCombo: 'shift_s' },
  { id: 'toggle-themes', label: 'Themes', group: 'Panels', defaultCombo: 'shift_t' },
  // Id kept from when it was the Monitor panel, so customised combos survive.
  { id: 'toggle-monitor', label: 'Performance', group: 'Panels', defaultCombo: 'shift_m' },
  { id: 'toggle-settings', label: 'Settings', group: 'Panels', defaultCombo: 'meta_,' },
  // Maximize the panel you opened last into a sheet over the app, or restore it.
  { id: 'toggle-panel-full', label: 'Maximize / restore the open panel', group: 'Panels', defaultCombo: 'shift_x' },

  { id: 'copilot-new-chat', label: 'New Copilot chat', group: 'Copilot', defaultCombo: 'meta_shift_n' },
  { id: 'copilot-toggle-controls', label: 'Toggle chat settings', group: 'Copilot', defaultCombo: 'meta_alt_s' },
  { id: 'copilot-toggle-connectors', label: 'Toggle connectors', group: 'Copilot', defaultCombo: 'meta_alt_1' },
  { id: 'copilot-toggle-widgets', label: 'Toggle widgets', group: 'Copilot', defaultCombo: 'meta_alt_2' },
  { id: 'copilot-toggle-web', label: 'Toggle web search', group: 'Copilot', defaultCombo: 'meta_alt_3' },
  { id: 'copilot-toggle-trading', label: 'Toggle trading', group: 'Copilot', defaultCombo: 'meta_alt_4' },
  { id: 'copilot-toggle-app', label: 'Toggle app control', group: 'Copilot', defaultCombo: 'meta_alt_6' },
  { id: 'copilot-toggle-crt', label: 'Toggle CRT mode', group: 'Copilot', defaultCombo: 'meta_alt_5' },
  { id: 'copilot-reasoning-fast', label: 'Reasoning: fast', group: 'Copilot', defaultCombo: 'alt_f' },
  { id: 'copilot-reasoning-balanced', label: 'Reasoning: balanced', group: 'Copilot', defaultCombo: 'alt_b' },
  { id: 'copilot-reasoning-deep', label: 'Reasoning: deep', group: 'Copilot', defaultCombo: 'alt_d' },
]

// `key` is a stable i18n lookup id (settings.shortcuts.fixed.<key>); `label` is
// the English fallback / inline doc. SettingsPanel renders the translated label.
export const FIXED_SHORTCUTS = [
  { key: 'toggle-fullscreen', label: 'Full screen', group: 'General', kbds: ['F11'] },
  // Page zoom is owned by useUiZoom (Settings → General): same chords as the
  // browser, but applied in-app so they don't stack with CSS zoom.
  { key: 'zoom-in', label: 'Zoom in', group: 'General', kbds: ['meta', '+'] },
  { key: 'zoom-out', label: 'Zoom out', group: 'General', kbds: ['meta', '-'] },
  { key: 'zoom-reset', label: 'Reset zoom', group: 'General', kbds: ['meta', '0'] },
  { key: 'screen-1-9', label: 'Go to screen 1–9', group: 'Screens', kbds: ['1...9'] },
  { key: 'submit-prompt', label: 'Submit prompt', group: 'Widgets', kbds: ['meta', 'enter'] },
] as const

/** Browser-native fullscreen hint for context menus (not app-recordable). */
export const FULLSCREEN_KBDS = ['F11'] as const

const KEY_DISPLAY: Record<string, string> = {
  arrowright: '→',
  arrowleft: '←',
  arrowup: '↑',
  arrowdown: '↓',
  backspace: '⌫',
  f11: 'F11',
}

let _initialized = false

export function useShortcutConfig() {
  const overrides = useState<Record<string, string>>('nexow-shortcut-overrides', () => ({}))
  const recording = useState<string | null>('nexow-shortcut-recording', () => null)

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem('nexow-shortcut-overrides')
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, string>
        // Fullscreen is browser-native F11 — drop any legacy app binding (e.g. Ctrl+H).
        if ('toggle-fullscreen' in parsed) {
          delete parsed['toggle-fullscreen']
          localStorage.setItem('nexow-shortcut-overrides', JSON.stringify(parsed))
          // The old Ctrl+H fullscreen binding often left users stuck in header autohide.
          localStorage.setItem('nexow-reset-header-autohide', '1')
        }
        // Canvas zoom defaults moved = → Alt → Shift → the +/−/0 keys. Drop
        // those trial bindings so the current defaults actually take effect.
        const staleZoom: Record<string, readonly string[]> = {
          'canvas-zoom-in': ['=', 'alt_+', 'shift_+'],
          'canvas-zoom-out': ['-', 'alt_-', 'shift_-'],
          'canvas-zoom-reset': ['0', 'alt_0', 'shift_0']
        }
        let zoomDirty = false
        for (const [id, olds] of Object.entries(staleZoom)) {
          if (olds.includes(parsed[id] ?? '')) {
            delete parsed[id]
            zoomDirty = true
          }
        }
        if (zoomDirty) localStorage.setItem('nexow-shortcut-overrides', JSON.stringify(parsed))
        overrides.value = parsed
      }
    }
    catch {}

    watch(overrides, (v) => {
      localStorage.setItem('nexow-shortcut-overrides', JSON.stringify(v))
    }, { deep: true })
  }

  function getCombo(id: string): string {
    if (id in overrides.value) return overrides.value[id] ?? ''
    return SHORTCUT_DEFS.find(d => d.id === id)?.defaultCombo ?? ''
  }

  function setCombo(id: string, combo: string) {
    if (combo) {
      for (const def of SHORTCUT_DEFS) {
        if (def.id !== id && getCombo(def.id) === combo) {
          overrides.value[def.id] = ''
        }
      }
    }
    const def = SHORTCUT_DEFS.find(d => d.id === id)
    if (def && combo === def.defaultCombo) {
      delete overrides.value[id]
    }
    else {
      overrides.value[id] = combo
    }
  }

  function resetOne(id: string) {
    const def = SHORTCUT_DEFS.find(d => d.id === id)
    if (def) {
      for (const other of SHORTCUT_DEFS) {
        if (other.id !== id && getCombo(other.id) === def.defaultCombo) {
          overrides.value[other.id] = ''
        }
      }
    }
    delete overrides.value[id]
  }

  function resetAll() {
    overrides.value = {}
  }

  function isCustomized(id: string): boolean {
    return id in overrides.value
  }

  function comboToKbds(combo: string): string[] {
    if (!combo) return []
    return combo.split('_').map(p =>
      KEY_DISPLAY[p] ?? (p.length === 1 && p >= 'a' && p <= 'z' ? p.toUpperCase() : p)
    )
  }

  function kbdsFor(id: string): string[] {
    return comboToKbds(getCombo(id))
  }

  function reloadFromStorage() {
    if (!import.meta.client) return
    try {
      const saved = localStorage.getItem('nexow-shortcut-overrides')
      overrides.value = saved ? (JSON.parse(saved) as Record<string, string>) : {}
    } catch {
      overrides.value = {}
    }
  }

  return { overrides, recording, getCombo, setCombo, resetOne, resetAll, isCustomized, comboToKbds, kbdsFor, reloadFromStorage }
}

// ---- Event ↔ combo conversion (client-only) ----

let _isMacCached: boolean | undefined

function isMac(): boolean {
  if (_isMacCached !== undefined) return _isMacCached
  _isMacCached = import.meta.client ? /Macintosh|Mac OS X/.test(navigator.userAgent) : false
  return _isMacCached
}

// Same physical buttons with and without Shift on US-like layouts. Zoom
// stores `+` so the menu reads "+"; Shift+= and Spanish + both fire.
// `e.code` covers Shift+plus producing `*` (Spanish) and the numpad.
const SHIFT_TWIN: Record<string, readonly string[]> = {
  '=': ['=', '+', '≠', '±'],
  '+': ['=', '+', '≠', '±'],
  '-': ['-', '_', '–', '—', '−'],
  '_': ['-', '_', '–', '—', '−']
}

const PLUS_CODES = new Set(['Equal', 'NumpadAdd', 'BracketRight'])
const MINUS_CODES = new Set(['Minus', 'NumpadSubtract', 'Slash'])

function eventKeyMatches(comboKey: string, e: KeyboardEvent): boolean {
  const pressed = e.key.toLowerCase()
  const twins = SHIFT_TWIN[comboKey]
  if (twins) {
    if (twins.includes(pressed)) return true
    if (comboKey === '=' || comboKey === '+') return PLUS_CODES.has(e.code)
    if (comboKey === '-' || comboKey === '_') return MINUS_CODES.has(e.code)
    return false
  }
  if (comboKey === '0') return pressed === '0' || e.code === 'Numpad0' || e.code === 'Digit0'
  return pressed === comboKey
}

export function matchesEvent(combo: string, e: KeyboardEvent): boolean {
  if (!combo) return false
  const parts = combo.toLowerCase().split('_')
  const key = parts.pop()!
  const mods = new Set(parts)
  const mac = isMac()

  const wantMeta = mods.has('meta')
  if (wantMeta !== (mac ? e.metaKey : e.ctrlKey)) return false
  // `+` / `_` / `0` share a physical button with a shifted twin. A combo
  // that omitted Shift still matches the shifted press; a combo that asked
  // for Shift still requires it.
  if (key in SHIFT_TWIN || key === '0') {
    if (mods.has('shift') && !e.shiftKey) return false
  }
  else if (mods.has('shift') !== e.shiftKey) {
    return false
  }
  if (mods.has('alt') !== e.altKey) return false
  if (mac && e.ctrlKey) return false
  if (!mac && e.metaKey) return false

  return eventKeyMatches(key, e)
}

export function eventToCombo(e: KeyboardEvent): string | null {
  const k = e.key.toLowerCase()
  if (['control', 'meta', 'shift', 'alt', 'os'].includes(k)) return null

  const mac = isMac()
  const parts: string[] = []
  if (mac ? e.metaKey : e.ctrlKey) parts.push('meta')
  if (e.shiftKey) parts.push('shift')
  if (e.altKey) parts.push('alt')
  parts.push(k)
  return parts.join('_')
}
