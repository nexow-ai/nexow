import { describe, expect, it, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { useToolbar, TOOLBAR_ACTIONS } from '~/composables/ui-chrome/useToolbar'

// The header toolbar's action catalogue + per-action visibility. Order is part
// of the contract: the show/hide menu renders from the SAME array, so the menu
// always reads top-to-bottom like the toolbar itself.
//
// The localStorage restore sits behind a MODULE-LEVEL guard that fires once per
// module lifetime, so it gets exactly one shot — seed the key at import time,
// before anything calls the composable.
localStorage.setItem('nexow-toolbar-hidden', JSON.stringify({ undo: true, redo: true }))

describe('useToolbar', () => {
  // Deliberately no reset here: this block owns the one-shot restore path.
  it('restores the saved hidden set on first use', () => {
    const { hidden, isVisible, visibleActions } = useToolbar()

    expect(hidden.value).toEqual({ undo: true, redo: true })
    expect(isVisible('undo')).toBe(false)
    expect(isVisible('screenshot')).toBe(true)
    expect(visibleActions.value.map(a => a.id)).not.toContain('redo')
  })

  describe('from a fresh configuration', () => {
    beforeEach(() => {
      useToolbar().hidden.value = {}
    })

    it('shows every default-visible action on a fresh install', () => {
      const { visibleActions, isVisible } = useToolbar()
      // cloud-sync starts hidden; everything else is on.
      const defaults = TOOLBAR_ACTIONS.filter(a => a.id !== 'cloud-sync')
      expect(visibleActions.value.map(a => a.id)).toEqual(defaults.map(a => a.id))
      for (const a of defaults) expect(isVisible(a.id)).toBe(true)
      expect(isVisible('cloud-sync')).toBe(false)
    })

    it('keeps visible actions in catalogue order after a hide', () => {
      const { toggle, visibleActions } = useToolbar()
      toggle('undo')

      expect(visibleActions.value.map(a => a.id)).toEqual(
        TOOLBAR_ACTIONS.filter(a => a.id !== 'undo' && a.id !== 'cloud-sync').map(a => a.id)
      )
    })

    it('toggles a single action without disturbing the others', () => {
      const { toggle, isVisible } = useToolbar()

      toggle('screenshot')
      expect(isVisible('screenshot')).toBe(false)
      expect(isVisible('undo')).toBe(true)

      toggle('screenshot')
      expect(isVisible('screenshot')).toBe(true)
    })

    // Re-showing DELETES the key rather than setting it false, so the persisted
    // map never accumulates a row per action anyone has ever touched.
    it('drops the key entirely when an action is re-shown', () => {
      const { toggle, hidden } = useToolbar()

      toggle('credits')
      expect(hidden.value).toEqual({ credits: true })

      toggle('credits')
      expect(hidden.value).toEqual({})
      expect('credits' in hidden.value).toBe(false)
    })

    // The watch is deep, but the composable still REPLACES the object on every
    // toggle — mutating a key in place would leave `delete`d entries in the JSON.
    // cloud-sync is default-hidden: the flip key means "show it", not "hide it".
    it('writes the hidden set back to localStorage', async () => {
      const { toggle, isVisible } = useToolbar()
      toggle('cloud-sync')
      await nextTick()

      expect(isVisible('cloud-sync')).toBe(true)
      expect(JSON.parse(localStorage.getItem('nexow-toolbar-hidden')!)).toEqual({ 'cloud-sync': true })
    })

    it('toggles the whole tray independently of the action set', () => {
      const { trayVisible, toggleTray, visibleActions } = useToolbar()
      const before = visibleActions.value.length

      expect(trayVisible.value).toBe(true)
      toggleTray()
      expect(trayVisible.value).toBe(false)
      // Hiding the tray hides the strip; it does not un-configure it.
      expect(visibleActions.value).toHaveLength(before)

      toggleTray()
      expect(trayVisible.value).toBe(true)
    })

    it('shares one configuration across instances', () => {
      useToolbar().toggle('auto-layout')
      expect(useToolbar().isVisible('auto-layout')).toBe(false)
    })
  })

  it('gives every action a unique id, an i18n key and an icon', () => {
    const ids = TOOLBAR_ACTIONS.map(a => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of TOOLBAR_ACTIONS) {
      expect(a.labelKey).toMatch(/^\w+$/)
      expect(a.icon).toMatch(/^i-lucide-/)
    }
  })
})
