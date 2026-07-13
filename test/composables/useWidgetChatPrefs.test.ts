// Fast is the default build mode (extended thinking made every widget build slow for
// little gain). The composable holds module-level singleton state + a one-shot
// migration, so each test starts from a fresh module via vi.resetModules().

import { describe, it, expect, beforeEach } from 'vitest'

const STORAGE_KEY = 'nexow-widget-chat-prefs'
const MIGRATION_KEY = 'nexow-widget-chat-prefs-fast-default'

async function freshPrefs(widgetId = 'w1') {
  const { vi } = await import('vitest')
  vi.resetModules()
  const { useWidgetChatPrefs } = await import('~/composables/widgets/useWidgetChatPrefs')
  return useWidgetChatPrefs(widgetId)
}

beforeEach(() => {
  localStorage.clear()
})

describe('useWidgetChatPrefs defaults', () => {
  it('builds in Fast mode on a fresh install — reasoning is opt-in', async () => {
    const { prefs } = await freshPrefs()
    expect(prefs.value.fastResponse).toBe(true)
    expect(prefs.value.deepThink).toBe(false)
  })

  it('keeps fast and deep mutually exclusive', async () => {
    const { prefs, toggle } = await freshPrefs()
    toggle('deepThink')
    expect(prefs.value.deepThink).toBe(true)
    expect(prefs.value.fastResponse).toBe(false)

    toggle('fastResponse')
    expect(prefs.value.fastResponse).toBe(true)
    expect(prefs.value.deepThink).toBe(false)
  })
})

describe('one-shot migration onto the Fast default', () => {
  it('carries a widget saved under the OLD default onto Fast', async () => {
    // Any widget the user ever touched has an explicit fastResponse: false written by
    // the old default — without the migration it would stay slow forever.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      w1: { fastResponse: false, deepThink: false, webSearch: true }
    }))

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.fastResponse).toBe(true)
    // Unrelated toggles survive.
    expect(prefs.value.webSearch).toBe(true)
    expect(localStorage.getItem(MIGRATION_KEY)).toBe('1')
  })

  it('leaves an explicit deep-think choice alone', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      w1: { fastResponse: false, deepThink: true, webSearch: false }
    }))

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.deepThink).toBe(true)
    expect(prefs.value.fastResponse).toBe(false)
  })

  it('does not re-run — turning Fast back off stays off across reloads', async () => {
    localStorage.setItem(MIGRATION_KEY, '1')
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      w1: { fastResponse: false, deepThink: false, webSearch: false }
    }))

    const { prefs } = await freshPrefs('w1')
    expect(prefs.value.fastResponse).toBe(false)
  })
})
