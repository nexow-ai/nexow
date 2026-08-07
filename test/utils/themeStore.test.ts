// @vitest-environment node
// The per-key named-theme store (one localStorage key per theme) + the one-time
// migrations from both legacy stores: the `nexow-appearance-themes` array and
// the retired `nexow-themes` IndexedDB (via the injectable reader).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  THEME_KEY_PREFIX, LEGACY_THEMES_KEY, themeStorageKey,
  listStoredThemes, putStoredTheme, removeStoredTheme,
  migrateLegacyArray, migrateFromIndexedDb
} from '~/themes/themeStore'
import { MAX_THEMES, type UserTheme } from '~/themes/contract'
import { defaultAppearance, canonicalLook } from '~/composables/settings/useAppearance'

// Minimal in-memory localStorage for the node environment.
class MemStorage {
  private map = new Map<string, string>()
  get length() { return this.map.size }
  key(i: number) { return [...this.map.keys()][i] ?? null }
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null }
  setItem(k: string, v: string) { this.map.set(k, String(v)) }
  removeItem(k: string) { this.map.delete(k) }
  clear() { this.map.clear() }
}
;(globalThis as Record<string, unknown>).localStorage = new MemStorage()

function makeUserTheme(id: string, name = id, updatedAt = 1000): UserTheme {
  return {
    id, name, description: null, isShared: false,
    createdAt: updatedAt, updatedAt,
    prefs: canonicalLook(defaultAppearance())
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('themeStore per-key CRUD', () => {
  it('puts one key per theme and lists newest edit first', () => {
    putStoredTheme(makeUserTheme('a', 'A', 100))
    putStoredTheme(makeUserTheme('b', 'B', 300))
    putStoredTheme(makeUserTheme('c', 'C', 200))
    expect(localStorage.getItem(themeStorageKey('a'))).toBeTruthy()
    expect(listStoredThemes().map(t => t.id)).toEqual(['b', 'c', 'a'])
  })

  it('remove deletes exactly that theme key', () => {
    putStoredTheme(makeUserTheme('a'))
    putStoredTheme(makeUserTheme('b'))
    removeStoredTheme('a')
    expect(localStorage.getItem(themeStorageKey('a'))).toBeNull()
    expect(listStoredThemes().map(t => t.id)).toEqual(['b'])
  })

  it('skips malformed records and key/id mismatches (no resurrection under two ids)', () => {
    localStorage.setItem(`${THEME_KEY_PREFIX}junk`, 'not json')
    localStorage.setItem(`${THEME_KEY_PREFIX}noname`, JSON.stringify({ id: 'noname', name: '  ' }))
    // Record whose embedded id doesn't match the key suffix.
    localStorage.setItem(`${THEME_KEY_PREFIX}other`, JSON.stringify(makeUserTheme('a')))
    putStoredTheme(makeUserTheme('good'))
    expect(listStoredThemes().map(t => t.id)).toEqual(['good'])
  })

  it('clamps stored prefs through canonicalLook on read (hostile data never reaches CSS)', () => {
    const theme = makeUserTheme('x')
    // Deliberately invalid: an out-of-range radius, a javascript: URL smuggled in as
    // a colour, and a partial ThemeDef. The cast is the POINT — this is what hostile
    // storage looks like, and the assertion below is that canonicalLook clamps it
    // before any of it reaches CSS.
    theme.prefs = {
      radius: 'huge',
      mode: 'dark',
      activePreset: 'x',
      themes: { light: { accent: { type: 'custom', hex: 'javascript:alert(1)' } } }
    } as unknown as UserTheme['prefs']
    localStorage.setItem(themeStorageKey('x'), JSON.stringify(theme))
    const [read] = listStoredThemes()
    expect(read!.prefs.radius).toBe('md')
    expect(read!.prefs.mode).toBe('system')
    expect(read!.prefs.activePreset).toBeNull()
    expect(read!.prefs.themes.light.accent).toEqual({ type: 'palette', name: 'teal' })
  })
})

describe('migrateLegacyArray', () => {
  it('splits the legacy array into per-theme keys, ids verbatim, order preserved, key removed', () => {
    const prefs = defaultAppearance()
    localStorage.setItem(LEGACY_THEMES_KEY, JSON.stringify([
      { id: 'user:one', name: 'One', prefs },
      { id: 'user:two', name: 'Two', prefs }
    ]))
    migrateLegacyArray()
    expect(localStorage.getItem(LEGACY_THEMES_KEY)).toBeNull()
    // Array order preserved in the updatedAt-desc listing (descending stamps).
    expect(listStoredThemes().map(t => t.id)).toEqual(['user:one', 'user:two'])
    expect(listStoredThemes().map(t => t.name)).toEqual(['One', 'Two'])
  })

  it('is idempotent and never duplicates an already-migrated id', () => {
    putStoredTheme(makeUserTheme('user:one', 'Already here'))
    localStorage.setItem(LEGACY_THEMES_KEY, JSON.stringify([
      { id: 'user:one', name: 'Legacy copy', prefs: defaultAppearance() }
    ]))
    migrateLegacyArray()
    migrateLegacyArray() // second run: legacy key already gone, no-op
    const themes = listStoredThemes()
    expect(themes).toHaveLength(1)
    expect(themes[0]!.name).toBe('Already here')
  })

  it('drops overflow beyond MAX_THEMES with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const entries = Array.from({ length: MAX_THEMES + 3 }, (_, i) => ({
      id: `user:${i}`, name: `T${i}`, prefs: defaultAppearance()
    }))
    localStorage.setItem(LEGACY_THEMES_KEY, JSON.stringify(entries))
    migrateLegacyArray()
    expect(listStoredThemes()).toHaveLength(MAX_THEMES)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('removes an unparseable legacy key without touching existing themes', () => {
    putStoredTheme(makeUserTheme('keep'))
    localStorage.setItem(LEGACY_THEMES_KEY, '{broken')
    migrateLegacyArray()
    expect(localStorage.getItem(LEGACY_THEMES_KEY)).toBeNull()
    expect(listStoredThemes()).toHaveLength(1)
  })
})

describe('migrateFromIndexedDb', () => {
  it('returns 0 without writing when the reader reports no legacy DB', async () => {
    expect(await migrateFromIndexedDb(async () => null)).toBe(0)
    expect(listStoredThemes()).toHaveLength(0)
  })

  it('folds records in, dedupes by id, and reports how many were added', async () => {
    putStoredTheme(makeUserTheme('dup', 'Existing', 50))
    const added = await migrateFromIndexedDb(async () => [
      makeUserTheme('dup', 'DB copy', 60),
      makeUserTheme('new', 'From DB', 70),
      'garbage'
    ])
    expect(added).toBe(1)
    const themes = listStoredThemes()
    expect(themes.map(t => t.id).sort()).toEqual(['dup', 'new'])
    expect(themes.find(t => t.id === 'dup')!.name).toBe('Existing')
  })

  it('keeps the newest records when the cap forces a choice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const records = Array.from({ length: MAX_THEMES + 2 }, (_, i) =>
      makeUserTheme(`db:${i}`, `T${i}`, i)
    )
    const added = await migrateFromIndexedDb(async () => records)
    expect(added).toBe(MAX_THEMES)
    const kept = listStoredThemes().map(t => t.id)
    // Newest updatedAt win; the two oldest were dropped.
    expect(kept).not.toContain('db:0')
    expect(kept).not.toContain('db:1')
    expect(warn).toHaveBeenCalledOnce()
  })
})
