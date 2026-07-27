// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  deleteScreenLibraryEntry,
  deleteWorkspaceLibraryEntry,
  exportWidgetDb,
  getScreenLibrary,
  getWorkspaceLibrary,
  importWidgetDb,
  saveScreenToLibrary,
  saveWorkspaceToLibrary,
  updateScreenLibraryEntry,
  updateWorkspaceLibraryEntry
} from '~/widgets/db'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'

// The saved-screen and saved-workspace stores: the local half of the marketplace's
// larger units. They must round-trip whole (a screen carries its widgets' code), keep
// their PROVENANCE stamp — which is what makes a republish continue a lineage instead
// of forking a new one — and travel in backup export/import like every other store.

const screen = (title: string): ScreenPayload => ({
  title,
  widgets: [{ ref: 'w1', title: 'Price', fx: 0, fy: 0, fw: 0.5, fh: 0.5, code: 'export function render(){}' }],
  groups: [],
  links: []
})

const origin: AssetOrigin = {
  kind: 'screen',
  assetId: 'asset-2',
  rootId: 'asset-1',
  version: 2,
  authorId: 'user-2',
  authorUsername: 'bob',
  originAuthorUsername: 'alice',
  publishedAt: '2026-07-20T10:00:00Z',
  installedAt: 1_700_000_000_000
}

describe('screen library', () => {
  it('saves and lists a screen, newest first', async () => {
    const first = await saveScreenToLibrary({ title: 'One', screen: screen('One') })
    const second = await saveScreenToLibrary({ title: 'Two', screen: screen('Two') })

    const entries = await getScreenLibrary()
    const ids = entries.map((e) => e.id)
    expect(ids).toContain(first.id)
    expect(ids.indexOf(second.id)).toBeLessThanOrEqual(ids.indexOf(first.id))

    const stored = entries.find((e) => e.id === first.id)!
    expect(stored.screen.widgets[0]!.code).toBe('export function render(){}')
  })

  it('keeps the provenance stamp a marketplace install writes', async () => {
    const entry = await saveScreenToLibrary({ title: 'Installed', screen: screen('Installed'), origin })
    const stored = (await getScreenLibrary()).find((e) => e.id === entry.id)!
    expect(stored.origin).toEqual(origin)
  })

  it('patches title, metadata and origin without touching the payload', async () => {
    const entry = await saveScreenToLibrary({ title: 'Before', screen: screen('Before') })
    await updateScreenLibraryEntry(entry.id, {
      title: 'After',
      meta: { description: 'A desk', category: 'markets', tags: ['btc'] },
      origin
    })

    const stored = (await getScreenLibrary()).find((e) => e.id === entry.id)!
    expect(stored.title).toBe('After')
    expect(stored.meta).toEqual({ description: 'A desk', category: 'markets', tags: ['btc'] })
    expect(stored.origin).toEqual(origin)
    expect(stored.screen.widgets).toHaveLength(1)
    expect(stored.updatedAt).toBeGreaterThanOrEqual(entry.updatedAt)
  })

  it('ignores a patch for an entry that is gone', async () => {
    await expect(updateScreenLibraryEntry('missing', { title: 'x' })).resolves.toBeUndefined()
  })

  it('deletes an entry', async () => {
    const entry = await saveScreenToLibrary({ title: 'Doomed', screen: screen('Doomed') })
    await deleteScreenLibraryEntry(entry.id)
    expect((await getScreenLibrary()).some((e) => e.id === entry.id)).toBe(false)
  })
})

describe('workspace library', () => {
  it('saves a multi-screen workspace with its rail icon', async () => {
    const entry = await saveWorkspaceToLibrary({
      title: 'Trading',
      icon: 'TR',
      screens: [screen('One'), screen('Two')]
    })

    const stored = (await getWorkspaceLibrary()).find((e) => e.id === entry.id)!
    expect(stored.icon).toBe('TR')
    expect(stored.screens.map((s) => s.title)).toEqual(['One', 'Two'])
  })

  it('patches its editable fields', async () => {
    const entry = await saveWorkspaceToLibrary({ title: 'Before', screens: [screen('One')] })
    await updateWorkspaceLibraryEntry(entry.id, { title: 'After', icon: 'AF', origin })

    const stored = (await getWorkspaceLibrary()).find((e) => e.id === entry.id)!
    expect(stored).toMatchObject({ title: 'After', icon: 'AF' })
    expect(stored.origin).toEqual(origin)
  })

  it('deletes an entry', async () => {
    const entry = await saveWorkspaceToLibrary({ title: 'Doomed', screens: [screen('One')] })
    await deleteWorkspaceLibraryEntry(entry.id)
    expect((await getWorkspaceLibrary()).some((e) => e.id === entry.id)).toBe(false)
  })
})

describe('backup round-trip', () => {
  it('carries saved screens and workspaces through export/import', async () => {
    await saveScreenToLibrary({ title: 'Backed up', screen: screen('Backed up'), origin })
    await saveWorkspaceToLibrary({ title: 'Backed up ws', screens: [screen('One')] })

    const dump = await exportWidgetDb()
    expect(dump.screenLibrary?.some((e) => e.title === 'Backed up')).toBe(true)
    expect(dump.workspaceLibrary?.some((e) => e.title === 'Backed up ws')).toBe(true)

    // A restore is a clean replace: importing the dump back must reproduce it, and
    // importing a dump WITHOUT these stores must clear them (not silently keep them).
    await importWidgetDb(dump)
    expect((await getScreenLibrary()).some((e) => e.title === 'Backed up')).toBe(true)

    await importWidgetDb({ ...dump, screenLibrary: [], workspaceLibrary: [] })
    expect(await getScreenLibrary()).toEqual([])
    expect(await getWorkspaceLibrary()).toEqual([])
  })
})
