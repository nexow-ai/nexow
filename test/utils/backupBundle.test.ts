// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  addVersion,
  getWidgetRecord,
  setWidgetState,
  getWidgetState,
  saveToLibrary,
  getLibrary,
  deleteWidgetRecord,
  deleteLibraryEntry
} from '~/utils/widgetDb'
import { addLink, getLink, addLinkVersion } from '~/utils/linkDb'
import { exportBundle, importBundle, parseBundle, BUNDLE_FORMAT } from '~/utils/backupBundle'

let n = 0
const wid = () => `bk-${Date.now()}-${n++}`

describe('backupBundle — export/import round-trip (replace semantics)', () => {
  it('restores widgets, library, state and links verbatim after a wipe', async () => {
    const id = wid()
    await addVersion(id, { prompt: 'p', code: 'CODE' })
    await setWidgetState(id, { k: 1 })
    const lib = await saveToLibrary({
      title: 'L',
      versions: [{ id: 'lv', prompt: '', code: 'X', createdAt: 0 }],
      activeVersionId: 'lv'
    })
    const link = await addLink({ sourceWidgetId: id, targetWidgetId: 'other' })
    await addLinkVersion(link.id, { prompt: 'lp', code: 'LC' })

    const bundle = await exportBundle({ includeSecrets: false })
    expect(bundle.format).toBe(BUNDLE_FORMAT)
    // Secrets excluded by default.
    expect(bundle.connections).toEqual([])
    expect(bundle.secrets).toEqual([])

    // Wipe everything we created (deleteWidgetRecord cascades state + links).
    await deleteWidgetRecord(id)
    await deleteLibraryEntry(lib.id)
    expect(await getWidgetRecord(id)).toBeUndefined()
    expect(await getLink(link.id)).toBeUndefined()

    // Restore from the bundle.
    await importBundle(bundle)
    expect((await getWidgetRecord(id))?.versions[0]?.code).toBe('CODE')
    expect(await getWidgetState(id)).toEqual({ k: 1 })
    expect((await getLibrary()).some((e) => e.id === lib.id)).toBe(true)
    expect((await getLink(link.id))?.sourceWidgetId).toBe(id)
  })

  it('parseBundle rejects non-backup JSON and bundles from a newer version', () => {
    expect(() => parseBundle('not json')).toThrow()
    expect(() => parseBundle('{"hello":1}')).toThrow()
    expect(() => parseBundle(JSON.stringify({ format: BUNDLE_FORMAT, bundleVersion: 999 }))).toThrow()
  })
})
