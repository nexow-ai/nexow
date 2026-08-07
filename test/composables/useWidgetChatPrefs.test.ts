// The widget creator's reasoning dial: fast / balanced / deep, Balanced by DEFAULT
// (thinking stays visible; only Deep's elevated output effort is opt-in). The
// composable holds module-level singleton state, so each test starts fresh via
// vi.resetModules().

import { describe, it, expect, beforeEach } from 'vitest'

const STORAGE_KEY = 'nexow-widget-chat-prefs'

async function freshPrefs(widgetId = 'w1') {
  const { vi } = await import('vitest')
  vi.resetModules()
  const { useWidgetChatPrefs } = await import('~/composables/widgets/useWidgetChatPrefs')
  return useWidgetChatPrefs(widgetId)
}

function saved(entries: Record<string, unknown>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
}

beforeEach(() => {
  localStorage.clear()
})

describe('useWidgetChatPrefs', () => {
  it('builds in Balanced mode on a fresh install — reasoning shows by default, web search too', async () => {
    const { prefs } = await freshPrefs()
    expect(prefs.value.reasoningLevel).toBe('balanced')
    expect(prefs.value.webSearch).toBe(true)
  })

  it('moves the dial, one level at a time', async () => {
    const { prefs, setReasoning } = await freshPrefs()
    setReasoning('deep')
    expect(prefs.value.reasoningLevel).toBe('deep')
    setReasoning('balanced')
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })

  it('keeps the dial and the web toggle independent', async () => {
    const { prefs, setReasoning, toggle } = await freshPrefs()
    setReasoning('deep')
    toggle('webSearch')
    expect(prefs.value.webSearch).toBe(false)
    expect(prefs.value.reasoningLevel).toBe('deep')
  })

  it('scopes prefs per widget', async () => {
    const { setReasoning } = await freshPrefs('w1')
    setReasoning('deep')
    // Same module instance, different widget id → its own entry, still defaulted.
    const { useWidgetChatPrefs } = await import('~/composables/widgets/useWidgetChatPrefs')
    expect(useWidgetChatPrefs('w2').prefs.value.reasoningLevel).toBe('balanced')
  })
})

// Connections the user pinned to a widget's conversation, from the composer's
// "+" → Connections picker. Order is pick order, so the chips don't reshuffle.
describe('pinned connections', () => {
  it('pins nothing by default', async () => {
    const { prefs } = await freshPrefs()
    expect(prefs.value.venueIds).toEqual([])
  })

  it('toggles a venue on and back off, preserving pick order', async () => {
    const { prefs, toggleVenue } = await freshPrefs()
    toggleVenue('kalshi')
    toggleVenue('oanda')
    expect(prefs.value.venueIds).toEqual(['kalshi', 'oanda'])
    toggleVenue('kalshi')
    expect(prefs.value.venueIds).toEqual(['oanda'])
  })

  it('clears every pin at once', async () => {
    const { prefs, toggleVenue, clearVenues } = await freshPrefs()
    toggleVenue('kalshi')
    toggleVenue('oanda')
    clearVenues()
    expect(prefs.value.venueIds).toEqual([])
  })

  it('survives a reload, and degrades a malformed list to none', async () => {
    saved({ w1: { reasoningLevel: 'fast', webSearch: false, venueIds: ['polygon', 42] } })
    const { prefs } = await freshPrefs('w1')
    // A blob written by another device (settings applier) is not trusted blindly.
    expect(prefs.value.venueIds).toEqual(['polygon'])
  })
})

describe('migration from the legacy fast/deep booleans', () => {
  it('carries a widget saved under the OLD default onto the CURRENT default', async () => {
    // Every widget the user ever touched has an explicit fastResponse: false written
    // by the old default — honoring it literally would pin it to Fast (no reasoning
    // shown) forever, on a value nobody actually chose.
    saved({ w1: { fastResponse: false, deepThink: false, webSearch: true } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('balanced')
    expect(prefs.value.webSearch).toBe(true) // unrelated toggles survive
  })

  it('preserves an explicit deep-think choice', async () => {
    saved({ w1: { fastResponse: false, deepThink: true, webSearch: false } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('deep')
  })

  it('leaves an already-migrated entry alone — Balanced survives a reload', async () => {
    saved({ w1: { reasoningLevel: 'balanced', webSearch: false } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })

  it('drops the legacy boolean keys once written back', async () => {
    saved({ w1: { fastResponse: false, deepThink: true, webSearch: false } })

    const { setReasoning } = await freshPrefs('w1')
    setReasoning('balanced')
    await new Promise((r) => setTimeout(r))

    const written = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(written.w1).toEqual({ reasoningLevel: 'balanced', webSearch: false, venueIds: [] })
  })

  it('falls back to the default on a garbage level', async () => {
    saved({ w1: { reasoningLevel: 'ludicrous', webSearch: false } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })
})
