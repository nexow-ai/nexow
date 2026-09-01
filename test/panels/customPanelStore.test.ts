// The custom-panel persistence layer: per-key localStorage records that ride
// cloud sync as settings docs (the theme-store stance). What matters here is the
// quiet failures: malformed synced data must never reach the panel chrome, and a
// hand-edited key must not resurrect one panel under two ids.

import { beforeEach, describe, expect, it } from 'vitest'
import {
  CUSTOM_PANEL_ID_PREFIX, CUSTOM_PANEL_KEY_PREFIX, customPanelStorageKey,
  isCustomPanelId, listStoredCustomPanels, pickCustomPanelIcon,
  putStoredCustomPanel, removeStoredCustomPanel, sanitizeStoredCustomPanel,
  type CustomPanelDef
} from '~/panels/customPanelStore'
import { isSettingsDocKey } from '~/sync/docTypes'

function def(overrides: Partial<CustomPanelDef> = {}): CustomPanelDef {
  const id = overrides.id ?? `${CUSTOM_PANEL_ID_PREFIX}11111111-1111-1111-1111-111111111111`
  return {
    id,
    widgetId: 'w1',
    title: 'BTC ticker',
    icon: 'i-lucide-panel-right',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function clearStoredPanels() {
  const stale: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(CUSTOM_PANEL_KEY_PREFIX)) stale.push(k)
  }
  for (const k of stale) localStorage.removeItem(k)
}

describe('customPanelStore', () => {
  beforeEach(clearStoredPanels)

  it('round-trips a panel and lists in creation order', () => {
    putStoredCustomPanel(def({ id: `${CUSTOM_PANEL_ID_PREFIX}b`, createdAt: 2, title: 'Second' }))
    putStoredCustomPanel(def({ id: `${CUSTOM_PANEL_ID_PREFIX}a`, createdAt: 1, title: 'First' }))
    expect(listStoredCustomPanels().map(p => p.title)).toEqual(['First', 'Second'])
  })

  it('removes a panel by id', () => {
    const d = def()
    putStoredCustomPanel(d)
    removeStoredCustomPanel(d.id)
    expect(listStoredCustomPanels()).toEqual([])
  })

  it('rejects malformed records instead of letting them reach the chrome', () => {
    expect(sanitizeStoredCustomPanel(null)).toBeNull()
    expect(sanitizeStoredCustomPanel([])).toBeNull()
    expect(sanitizeStoredCustomPanel({ id: 'not-custom', widgetId: 'w', title: 'x' })).toBeNull()
    expect(sanitizeStoredCustomPanel({ id: `${CUSTOM_PANEL_ID_PREFIX}a`, widgetId: '', title: 'x' })).toBeNull()
    expect(sanitizeStoredCustomPanel({ id: `${CUSTOM_PANEL_ID_PREFIX}a`, widgetId: 'w', title: '   ' })).toBeNull()
  })

  it('falls back to a deterministic icon when the stored one is not a lucide name', () => {
    const parsed = sanitizeStoredCustomPanel({ ...def(), icon: 'javascript:alert(1)' })
    expect(parsed?.icon).toBe(pickCustomPanelIcon(def().id))
    expect(parsed?.icon.startsWith('i-lucide-')).toBe(true)
  })

  it('drops a record whose key does not match its own id', () => {
    const d = def()
    // Hand-edited: the record claims one id but sits under another key.
    localStorage.setItem(`${CUSTOM_PANEL_KEY_PREFIX}other`, JSON.stringify(d))
    expect(listStoredCustomPanels()).toEqual([])
  })

  it('skips unparseable JSON without breaking the listing', () => {
    localStorage.setItem(`${CUSTOM_PANEL_KEY_PREFIX}broken`, '{nope')
    putStoredCustomPanel(def())
    expect(listStoredCustomPanels()).toHaveLength(1)
  })

  it('classifies its keys as settings docs so panels follow the account', () => {
    expect(isSettingsDocKey(customPanelStorageKey(def().id))).toBe(true)
  })

  it('recognises only prefixed panel ids', () => {
    expect(isCustomPanelId(`${CUSTOM_PANEL_ID_PREFIX}x`)).toBe(true)
    expect(isCustomPanelId('library')).toBe(false)
    expect(isCustomPanelId('settings')).toBe(false)
  })
})
