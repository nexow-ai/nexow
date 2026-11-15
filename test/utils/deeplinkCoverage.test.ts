// The invariant that keeps the URL contract honest as the app grows: every surface
// someone can open must be reachable by a link.
//
// This is the failure the deep-link work exists to prevent, and it is the one that
// comes back silently — somebody adds a panel to PANEL_ACTIONS, ships it, and it is
// simply not addressable. Nothing breaks, nothing warns, the panel just cannot be
// shared. So the catalogues are compared directly, and adding a panel without a key
// fails here rather than in a support thread.

import { describe, it, expect } from 'vitest'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { DOCK_ITEMS } from '~/composables/ui-chrome/useDock'
import { INTENT_KEYS, PANEL_KEYS, POPUP_KEYS, SURFACE_KEYS, isPanelKey } from '~/deeplink/params'

describe('every panel is addressable', () => {
  it('has a query key for each entry of the panel strip', () => {
    const missing = PANEL_ACTIONS.map((a) => a.id).filter((id) => !isPanelKey(id))
    expect(missing).toEqual([])
  })

  it('claims no key for a panel that does not exist', () => {
    const ids = new Set(PANEL_ACTIONS.map((a) => a.id))
    expect(PANEL_KEYS.filter((key) => !ids.has(key))).toEqual([])
  })

  it('keeps the two catalogues the same size', () => {
    expect(PANEL_KEYS).toHaveLength(PANEL_ACTIONS.length)
  })
})

describe('every dock item is addressable', () => {
  // The dock hosts panel shortcuts (which resolve to panel keys) and its own two
  // popups. Between them, everything the pill can open has a link.
  it('resolves each dock item to a surface key', () => {
    const surfaces = new Set<string>(SURFACE_KEYS)
    // Kwami's mic is an ACTION (start / end a voice session), not a place: there is
    // nothing for a link to open. Its tab is addressable as `?copilot=kwami`.
    const actions = new Set<string>(['kwami'])
    const missing = DOCK_ITEMS.filter((id) => !surfaces.has(id) && !actions.has(id))
    expect(missing).toEqual([])
  })

  it('addresses the two popup bubbles', () => {
    expect(POPUP_KEYS).toContain('notifications')
    expect(POPUP_KEYS).toContain('messages')
  })
})

describe('keys are unique', () => {
  it('never gives two surfaces the same key', () => {
    expect(new Set(SURFACE_KEYS).size).toBe(SURFACE_KEYS.length)
  })

  // `x`/`y` (the canvas coordinate, plus the `w`/`screen` names it replaced),
  // `market`, `collab` and `q` address the canvas, the marketplace and live
  // sessions; a panel that took one of those names would silently hijack it.
  it('never collides with the canvas or listing keys', () => {
    for (const reserved of ['x', 'y', 'w', 'screen', 'market', 'collab', 'q', 'panel', 'tab']) {
      expect(SURFACE_KEYS as readonly string[]).not.toContain(reserved)
    }
  })

  // An intent is STRIPPED on every write. One sharing a name with a surface would
  // delete that surface's key on the next state change.
  it('never gives an intent the same name as a surface', () => {
    for (const key of INTENT_KEYS) {
      expect(SURFACE_KEYS as readonly string[]).not.toContain(key)
    }
  })
})
