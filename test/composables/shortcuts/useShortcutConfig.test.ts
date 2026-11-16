import { describe, expect, it, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import {
  useShortcutConfig,
  matchesEvent,
  eventToCombo,
  SHORTCUT_DEFS,
  SHORTCUT_GROUPS,
  FIXED_SHORTCUTS
} from '~/composables/shortcuts/useShortcutConfig'
import enSettings from '../../../i18n/locales/en/settings.json'
import esSettings from '../../../i18n/locales/es/settings.json'

// The keyboard map: a table of defaults plus a sparse override map, where an
// override of '' means DELIBERATELY UNBOUND (distinct from "no override", which
// falls back to the default). Rebinding is destructive by design — a combo can
// only belong to one action, so claiming one unbinds whoever held it.
//
// The localStorage restore sits behind a module-level guard that fires once per
// module lifetime, so seed the key here, before anything calls the composable.
localStorage.setItem('nexow-shortcut-overrides', JSON.stringify({
  'undo': 'meta_u',
  // A legacy binding for what is now browser-native F11. Restoring it would put
  // people back in the Ctrl+H trap, so the loader must purge it on sight.
  'toggle-fullscreen': 'meta_h',
  // Canvas zoom tried =, then Alt, then Shift. Those trial defaults must not
  // stick as overrides or the current +/−/0 chords never fire.
  'canvas-zoom-in': 'shift_+'
}))

describe('useShortcutConfig — restore', () => {
  it('loads saved overrides and purges the legacy fullscreen binding', () => {
    const { overrides, getCombo } = useShortcutConfig()

    expect(getCombo('undo')).toBe('meta_u')
    expect('toggle-fullscreen' in overrides.value).toBe(false)
    expect(getCombo('canvas-zoom-in')).toBe('+')
    expect('canvas-zoom-in' in overrides.value).toBe(false)
    // Purged from storage too, not just from memory.
    expect(JSON.parse(localStorage.getItem('nexow-shortcut-overrides')!))
      .toEqual({ undo: 'meta_u' })
    // The old Ctrl+H binding often left people stuck with a hidden header.
    expect(localStorage.getItem('nexow-reset-header-autohide')).toBe('1')
  })
})

describe('useShortcutConfig', () => {
  beforeEach(() => {
    useShortcutConfig().resetAll()
  })

  it('falls back to the default combo and reports an unknown id as unbound', () => {
    const { getCombo, isCustomized } = useShortcutConfig()
    expect(getCombo('undo')).toBe('meta_z')
    expect(isCustomized('undo')).toBe(false)
    expect(getCombo('not-a-shortcut')).toBe('')
  })

  it('records an override and reports it as customized', () => {
    const { setCombo, getCombo, isCustomized } = useShortcutConfig()
    setCombo('undo', 'meta_q')

    expect(getCombo('undo')).toBe('meta_q')
    expect(isCustomized('undo')).toBe(true)
  })

  // Rebinding back to the default DELETES the override rather than storing the
  // default value, so the persisted map only ever holds real deviations.
  it('drops the override when a combo is set back to its default', () => {
    const { setCombo, overrides, isCustomized } = useShortcutConfig()
    setCombo('undo', 'meta_q')
    setCombo('undo', 'meta_z')

    expect(isCustomized('undo')).toBe(false)
    expect(overrides.value).toEqual({})
  })

  // A combo belongs to exactly one action. Claiming one has to unbind the
  // previous owner, or two handlers would fire on one keypress.
  it('steals a combo from whichever action already had it', () => {
    const { setCombo, getCombo } = useShortcutConfig()

    // 'redo' ships as meta_shift_z — take it for 'add-widget'.
    setCombo('add-widget', 'meta_shift_z')

    expect(getCombo('add-widget')).toBe('meta_shift_z')
    expect(getCombo('redo')).toBe('') // unbound, not reverted to its default
  })

  it('leaves everyone else alone when the new combo is unused', () => {
    const { setCombo, getCombo } = useShortcutConfig()
    setCombo('undo', 'meta_shift_9')
    expect(getCombo('redo')).toBe('meta_shift_z')
  })

  // Clearing a binding is not a claim, so it must not unbind anyone else.
  it('unbinding an action does not disturb other actions', () => {
    const { setCombo, getCombo, isCustomized } = useShortcutConfig()
    setCombo('undo', '')

    expect(getCombo('undo')).toBe('')
    expect(isCustomized('undo')).toBe(true)
    expect(getCombo('redo')).toBe('meta_shift_z')
  })

  // Restoring a default is also a claim: whoever took that combo in the meantime
  // has to give it back, or the reset would recreate the duplicate it just fixed.
  it('resetOne restores the default and unbinds whoever had taken it', () => {
    const { setCombo, resetOne, getCombo, isCustomized } = useShortcutConfig()

    setCombo('add-widget', 'meta_z') // steals Undo's default
    expect(getCombo('undo')).toBe('')

    resetOne('undo')
    expect(getCombo('undo')).toBe('meta_z')
    expect(isCustomized('undo')).toBe(false)
    expect(getCombo('add-widget')).toBe('')
  })

  it('resetOne on an unknown id just drops any override', () => {
    const { overrides, resetOne } = useShortcutConfig()
    overrides.value = { 'ghost': 'x' }
    resetOne('ghost')
    expect(overrides.value).toEqual({})
  })

  it('resetAll wipes every customization', () => {
    const { setCombo, resetAll, overrides, getCombo } = useShortcutConfig()
    setCombo('undo', 'meta_q')
    setCombo('add-widget', 'meta_w')

    resetAll()
    expect(overrides.value).toEqual({})
    expect(getCombo('undo')).toBe('meta_z')
  })

  it('persists overrides to localStorage', async () => {
    const { setCombo } = useShortcutConfig()
    setCombo('undo', 'meta_q')
    await nextTick()

    expect(JSON.parse(localStorage.getItem('nexow-shortcut-overrides')!).undo).toBe('meta_q')
  })

  it('reloadFromStorage adopts an externally written map', () => {
    const { reloadFromStorage, getCombo } = useShortcutConfig()
    localStorage.setItem('nexow-shortcut-overrides', JSON.stringify({ undo: 'meta_k' }))

    reloadFromStorage()
    expect(getCombo('undo')).toBe('meta_k')
  })

  it('reloadFromStorage falls back to defaults on corrupt or missing storage', () => {
    const { reloadFromStorage, overrides, getCombo } = useShortcutConfig()

    localStorage.setItem('nexow-shortcut-overrides', '{not json')
    reloadFromStorage()
    expect(overrides.value).toEqual({})

    localStorage.removeItem('nexow-shortcut-overrides')
    reloadFromStorage()
    expect(overrides.value).toEqual({})
    expect(getCombo('undo')).toBe('meta_z')
  })

  describe('display', () => {
    it('renders each combo part as its own key cap', () => {
      const { comboToKbds } = useShortcutConfig()

      expect(comboToKbds('meta_shift_z')).toEqual(['meta', 'shift', 'Z'])
      expect(comboToKbds('n')).toEqual(['N'])
      expect(comboToKbds('meta_,')).toEqual(['meta', ','])
    })

    it('maps the unprintable keys to glyphs', () => {
      const { comboToKbds } = useShortcutConfig()

      expect(comboToKbds('meta_arrowleft')).toEqual(['meta', '←'])
      expect(comboToKbds('meta_arrowright')).toEqual(['meta', '→'])
      expect(comboToKbds('backspace')).toEqual(['⌫'])
    })

    it('renders nothing for an unbound action', () => {
      const { setCombo, comboToKbds, kbdsFor } = useShortcutConfig()
      expect(comboToKbds('')).toEqual([])

      setCombo('undo', '')
      expect(kbdsFor('undo')).toEqual([])
    })

    it('kbdsFor follows the live override', () => {
      const { setCombo, kbdsFor } = useShortcutConfig()
      expect(kbdsFor('undo')).toEqual(['meta', 'Z'])

      setCombo('undo', 'shift_arrowup')
      expect(kbdsFor('undo')).toEqual(['shift', '↑'])
    })

    it('renders canvas zoom as + / − / 0', () => {
      const { kbdsFor } = useShortcutConfig()
      expect(kbdsFor('canvas-zoom-in')).toEqual(['+'])
      expect(kbdsFor('canvas-zoom-out')).toEqual(['-'])
      expect(kbdsFor('canvas-zoom-reset')).toEqual(['0'])
    })
  })
})

// This environment's userAgent is not a Mac, so `meta` in a combo means the
// CONTROL key here — the same code path a Windows/Linux user runs.
describe('matchesEvent', () => {
  const ev = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)

  it('matches a plain key', () => {
    expect(matchesEvent('n', ev({ key: 'n' }))).toBe(true)
    expect(matchesEvent('n', ev({ key: 'm' }))).toBe(false)
  })

  it('is case-insensitive on the key', () => {
    expect(matchesEvent('l', ev({ key: 'L', shiftKey: false }))).toBe(true)
  })

  it('maps meta to ctrl off a Mac', () => {
    expect(matchesEvent('meta_z', ev({ key: 'z', ctrlKey: true }))).toBe(true)
    expect(matchesEvent('meta_z', ev({ key: 'z', metaKey: true }))).toBe(false)
  })

  // An UNLISTED modifier held down must not match — otherwise Ctrl+Shift+Z would
  // also fire Undo, on top of Redo.
  it('rejects extra modifiers the combo did not ask for', () => {
    expect(matchesEvent('meta_z', ev({ key: 'z', ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(matchesEvent('meta_z', ev({ key: 'z', ctrlKey: true, altKey: true }))).toBe(false)
    expect(matchesEvent('n', ev({ key: 'n', ctrlKey: true }))).toBe(false)
  })

  it('requires every modifier the combo does ask for', () => {
    expect(matchesEvent('meta_shift_z', ev({ key: 'z', ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(matchesEvent('meta_shift_z', ev({ key: 'z', ctrlKey: true }))).toBe(false)
  })

  // An unbound action must never fire, whatever is pressed.
  it('never matches an empty combo', () => {
    expect(matchesEvent('', ev({ key: 'z' }))).toBe(false)
    expect(matchesEvent('', ev({ key: '' }))).toBe(false)
  })

  // Canvas zoom stores `+`. The same physical button is `=` without Shift
  // (US) and `*` with Shift (Spanish); the numpad has its own codes.
  it('treats +/= and −/_ as the same button, and treats Shift as optional for them', () => {
    expect(matchesEvent('+', ev({ key: '+' }))).toBe(true)
    expect(matchesEvent('+', ev({ key: '=', shiftKey: true }))).toBe(true)
    expect(matchesEvent('+', ev({ key: 'Add', code: 'NumpadAdd' }))).toBe(true)
    expect(matchesEvent('+', ev({ key: '+', ctrlKey: true }))).toBe(false)

    expect(matchesEvent('-', ev({ key: '-' }))).toBe(true)
    expect(matchesEvent('-', ev({ key: '_', shiftKey: true }))).toBe(true)
    expect(matchesEvent('-', ev({ key: 'Subtract', code: 'NumpadSubtract' }))).toBe(true)

    expect(matchesEvent('0', ev({ key: '0' }))).toBe(true)
    expect(matchesEvent('0', ev({ key: '0', shiftKey: true, code: 'Numpad0' }))).toBe(true)
    expect(matchesEvent('0', ev({ key: '0', altKey: true }))).toBe(false)
  })

  // Spanish ISO: the + key is BracketRight (`*` once Shift is held); − is Slash.
  it('matches canvas zoom by physical code when Shift rewrites e.key', () => {
    expect(matchesEvent('+', ev({ key: '*', shiftKey: true, code: 'BracketRight' }))).toBe(true)
    expect(matchesEvent('+', ev({ key: '*', shiftKey: true, code: 'Digit8' }))).toBe(false)
    expect(matchesEvent('+', ev({ key: '+', code: 'BracketRight' }))).toBe(true)

    expect(matchesEvent('-', ev({ key: '_', shiftKey: true, code: 'Slash' }))).toBe(true)
    expect(matchesEvent('-', ev({ key: '-', code: 'Slash' }))).toBe(true)

    expect(matchesEvent('0', ev({ key: '=', shiftKey: true, code: 'Digit0' }))).toBe(true)
  })

  it('still requires Shift when the combo listed it, even on a twin key', () => {
    expect(matchesEvent('shift_+', ev({ key: '+', shiftKey: true }))).toBe(true)
    expect(matchesEvent('shift_+', ev({ key: '=' }))).toBe(false)
  })
})

describe('eventToCombo', () => {
  const ev = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)

  // While recording, the modifier keydowns arrive first. Committing on those
  // would capture "shift" as the whole shortcut.
  it('ignores a bare modifier press', () => {
    for (const key of ['Control', 'Meta', 'Shift', 'Alt', 'OS']) {
      expect(eventToCombo(ev({ key }))).toBeNull()
    }
  })

  it('builds a combo in canonical modifier order', () => {
    expect(eventToCombo(ev({ key: 'S', ctrlKey: true, shiftKey: true, altKey: true })))
      .toBe('meta_shift_alt_s')
    expect(eventToCombo(ev({ key: 'n' }))).toBe('n')
    expect(eventToCombo(ev({ key: 'ArrowLeft', ctrlKey: true }))).toBe('meta_arrowleft')
  })

  it('round-trips through matchesEvent', () => {
    const pressed = ev({ key: 'D', ctrlKey: true, shiftKey: true })
    const combo = eventToCombo(pressed)!
    expect(matchesEvent(combo, pressed)).toBe(true)
  })
})

// The defaults table is data, and a duplicate in it is a real bug: two actions
// would answer one keypress, with the winner decided by array order.
describe('SHORTCUT_DEFS', () => {
  it('has unique ids', () => {
    const ids = SHORTCUT_DEFS.map(d => d.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('has no duplicate default combos', () => {
    const seen = new Map<string, string>()
    for (const d of SHORTCUT_DEFS) {
      const clash = seen.get(d.defaultCombo)
      expect(clash, `${d.id} and ${clash} both default to ${d.defaultCombo}`).toBeUndefined()
      seen.set(d.defaultCombo, d.id)
    }
  })

  // Tile access returns with a modifier so it follows the current defaults and
  // preserves both the Kwami shortcut and the widget finder.
  it('gives tiles a modifier shortcut without taking either K binding', () => {
    const { getCombo, kbdsFor, resetAll } = useShortcutConfig()
    resetAll()
    expect(getCombo('toggle-tile')).toBe('shift_o')
    expect(kbdsFor('toggle-tile')).toEqual(['shift', 'O'])
    expect(getCombo('toggle-kwami')).toBe('shift_k')
    expect(getCombo('find-widget')).toBe('meta_k')
  })

  it('places every action in a declared group', () => {
    const groups = new Set<string>(SHORTCUT_GROUPS)
    for (const d of SHORTCUT_DEFS) expect(groups.has(d.group)).toBe(true)
    for (const f of FIXED_SHORTCUTS) expect(groups.has(f.group)).toBe(true)
  })

  // The fixed shortcuts are browser-native or numeric-range hints, so they must
  // NOT be recordable — an id in both tables would render twice in Settings.
  it('keeps fixed shortcuts out of the recordable table', () => {
    const ids = new Set(SHORTCUT_DEFS.map(d => d.id))
    for (const f of FIXED_SHORTCUTS) expect(ids.has(f.key)).toBe(false)
  })
})

// Settings → Shortcuts looks up `settings.shortcuts.defs.<id>` / `.fixed.<key>`.
// A missing leaf renders the raw path, so the catalog and the table must stay
// in lockstep in every shipped locale.
describe('shortcut catalog i18n', () => {
  const locales = [
    ['en', enSettings.settings.shortcuts],
    ['es', esSettings.settings.shortcuts]
  ] as const

  it('has a translated label for every recordable and fixed shortcut', () => {
    for (const [locale, shortcuts] of locales) {
      for (const def of SHORTCUT_DEFS) {
        expect(shortcuts.defs[def.id as keyof typeof shortcuts.defs], `${locale} defs.${def.id}`).toBeTruthy()
      }
      for (const fixed of FIXED_SHORTCUTS) {
        expect(shortcuts.fixed[fixed.key as keyof typeof shortcuts.fixed], `${locale} fixed.${fixed.key}`).toBeTruthy()
      }
      for (const group of SHORTCUT_GROUPS) {
        expect(shortcuts.groups[group], `${locale} groups.${group}`).toBeTruthy()
      }
    }
  })

  it('translates the restored tile shortcut in every shipped locale', () => {
    const settingsLocales = import.meta.glob<{
      settings: { shortcuts: { defs: Record<string, string> } }
    }>('../../../i18n/locales/*/settings.json', { eager: true, import: 'default' })

    for (const [path, locale] of Object.entries(settingsLocales)) {
      expect(locale.settings.shortcuts.defs['toggle-tile'], path).toBeTruthy()
    }
  })
})
