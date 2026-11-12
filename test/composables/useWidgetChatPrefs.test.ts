// The widget creator's reasoning dial: fast / balanced / deep, Balanced by DEFAULT
// (reasoning on and shown live until the user turns it off). The composable holds module-level
// singleton state, so each test starts fresh via vi.resetModules().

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
  it('builds with reasoning on (Balanced) on a fresh install, web search on', async () => {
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

// The composer's Reasoning button: a plain on/off, not the old 3-way dial.
// Each test uses its OWN widget id: the module-level useState singleton outlives
// vi.resetModules() whenever localStorage is empty (hydrateEntry only overwrites
// `all.value` when there's a saved blob to read), so reusing 'w1' here would pick
// up whatever an unrelated test left behind on it.
describe('toggleReasoning', () => {
  it('turns reasoning off from the Balanced default, landing on Fast', async () => {
    const { prefs, toggleReasoning } = await freshPrefs('reason-off')
    expect(prefs.value.reasoningLevel).toBe('balanced')
    toggleReasoning()
    expect(prefs.value.reasoningLevel).toBe('fast')
  })

  it('turns reasoning back on from Fast', async () => {
    const { prefs, toggleReasoning } = await freshPrefs('reason-on')
    toggleReasoning()
    expect(prefs.value.reasoningLevel).toBe('fast')
    toggleReasoning()
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })

  // Deep only exists today via old data (no UI writes it) — the button normalizes
  // it to Balanced rather than preserving a choice nobody made through this control.
  it('normalizes an explicit Deep to Balanced on the way back from off', async () => {
    const { prefs, setReasoning, toggleReasoning } = await freshPrefs('reason-deep')
    setReasoning('deep')
    toggleReasoning()
    expect(prefs.value.reasoningLevel).toBe('fast')
    toggleReasoning()
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })

  it('leaves web search and pinned connections untouched', async () => {
    const { prefs, toggle, toggleVenue, toggleReasoning } = await freshPrefs('reason-independent')
    toggle('webSearch')
    toggleVenue('binance')
    toggleReasoning()
    expect(prefs.value.webSearch).toBe(false)
    expect(prefs.value.venueIds).toEqual(['binance'])
  })
})

// Connections the user pinned to a widget's conversation, from the composer's
// "+" → Connections picker. Order is pick order, so the chips don't reshuffle.
describe('pinned connections', () => {
  it('keeps Turbo (a parallel team) off by default and sets it per widget', async () => {
    const { prefs, setTeam } = await freshPrefs('turbo')
    expect(prefs.value.team).toBe(false)
    setTeam(true)
    expect(prefs.value.team).toBe(true)
    setTeam(false)
    expect(prefs.value.team).toBe(false)
  })

  it('drops the old fast-mode `turbo` key: nobody lands in a team build they never chose', async () => {
    saved({ w1: { reasoningLevel: 'balanced', webSearch: true, turbo: true, venueIds: [] } })
    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.team).toBe(false)
    expect((prefs.value as unknown as Record<string, unknown>).turbo).toBeUndefined()
  })

  it('drains the queue in order by default, and remembers Parallel per widget', async () => {
    const { prefs, setQueueMode } = await freshPrefs('q')
    expect(prefs.value.queueMode).toBe('sequential')
    setQueueMode('parallel')
    expect(prefs.value.queueMode).toBe('parallel')
    saved({ w2: { queueMode: 'sideways' } })
    const other = await freshPrefs('w2')
    expect(other.prefs.value.queueMode).toBe('sequential')
  })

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
  it('carries a widget saved under the OLD default onto the CURRENT default (Balanced)', async () => {
    // A bare fastResponse: false / deepThink: false is not a deliberate choice —
    // land on the product default.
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

  it('leaves a stored level alone — Fast included — across a reload', async () => {
    saved({ w1: { reasoningLevel: 'fast', webSearch: false } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('fast')
  })

  it('drops the legacy boolean keys once written back', async () => {
    saved({ w1: { fastResponse: false, deepThink: true, webSearch: false } })

    const { setReasoning } = await freshPrefs('w1')
    setReasoning('balanced')
    await new Promise((r) => setTimeout(r))

    const written = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(written.w1).toEqual({ reasoningLevel: 'balanced', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] })
  })

  it('falls back to the default on a garbage level', async () => {
    saved({ w1: { reasoningLevel: 'ludicrous', webSearch: false } })

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })
})

// Turbo's cost consent: asked every time Turbo goes on, until this device says "don't ask again".
describe('useTurboConsent', () => {
  async function freshConsent() {
    const { vi } = await import('vitest')
    vi.resetModules()
    const { useTurboConsent } = await import('~/composables/widgets/useWidgetChatPrefs')
    return useTurboConsent()
  }

  it('is not given until remembered, and survives a reload once it is', async () => {
    const first = await freshConsent()
    expect(first.remembered.value).toBe(false)
    first.remember()
    expect(first.remembered.value).toBe(true)
    expect(localStorage.getItem('nexow-turbo-consent')).toBe('1')
    first.forget()
    expect(first.remembered.value).toBe(false)
    expect(localStorage.getItem('nexow-turbo-consent')).toBeNull()
  })
})
