// @vitest-environment happy-dom
//
// importBundle is a clean-replace across three IndexedDB databases AND localStorage, with no
// transaction spanning them. It cannot be made atomic — so the safety has to come from two
// places:
//
//   1. Reject a malformed bundle BEFORE the first write. parseBundle used to CAST the widget
//      dump rather than check it, so a corrupt file reached importWidgetDb with any shape at
//      all and blew up partway through — widgets replaced, layout still pointing at the old
//      ones, no rollback.
//   2. Make a torn import DETECTABLE. If it dies mid-way anyway (quota, tab close), the next
//      boot must say so and point at the recovery history rather than silently serving
//      half-replaced state.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { assertImportable, parseBundle, importBundle, wasImportTorn, clearImportTornMarker, type BackupBundle } from '~/backup'

const importWidgetDb = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('~/widgets/db', () => ({
  importWidgetDb,
  exportWidgetDb: vi.fn(async () => ({}))
}))
vi.mock('~/connections/connectionDb', () => ({
  importConnections: vi.fn(async () => {}),
  exportConnections: vi.fn(async () => [])
}))
vi.mock('~/utils/persistence/settingsDb', () => ({
  importSecrets: vi.fn(async () => {}),
  exportSecrets: vi.fn(async () => [])
}))
vi.mock('~/backup/recovery', () => ({ clearRecoverySnapshot: vi.fn(async () => {}) }))

function good(): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: { 'nexow-theme': 'dark' },
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  } as unknown as BackupBundle
}

beforeEach(() => {
  localStorage.clear()
  importWidgetDb.mockClear()
  importWidgetDb.mockImplementation(async () => {})
})

describe('a malformed bundle is rejected before ANY write', () => {
  it('rejects a widget dump that is not an object', () => {
    const b = { ...good(), widgets: 'nope' } as unknown as BackupBundle
    expect(() => assertImportable(b)).toThrow(/malformed/i)
  })

  it('rejects a widget collection that is not an array', () => {
    const b = good()
    ;(b.widgets as unknown as Record<string, unknown>).library = 'nope'
    expect(() => assertImportable(b)).toThrow(/library/i)
  })

  // Attachments ride the bundle now (they used to be dropped from it entirely), so
  // they have to be validated like every other collection — a string here would reach
  // the same put() loop and tear the import halfway through.
  it('rejects a malformed attachments collection', () => {
    const b = good()
    ;(b.widgets as unknown as Record<string, unknown>).attachments = 'nope'
    expect(() => assertImportable(b)).toThrow(/attachments/i)
  })

  it('rejects malformed connections / settings', () => {
    expect(() => assertImportable({ ...good(), connections: 'x' } as unknown as BackupBundle)).toThrow(/connections/i)
    expect(() => assertImportable({ ...good(), local: [] } as unknown as BackupBundle)).toThrow(/settings/i)
  })

  it('refuses a passphrase-sealed bundle that was never unlocked', () => {
    const b = { ...good(), secretsEnc: { ct: 'x' } } as unknown as BackupBundle
    expect(() => assertImportable(b)).toThrow(/passphrase/i)
  })

  it('importBundle touches NOTHING when the bundle is malformed', async () => {
    localStorage.setItem('nexow-theme', 'light') // existing user data
    const b = { ...good(), widgets: { widgets: 'not-an-array' } } as unknown as BackupBundle

    await expect(importBundle(b)).rejects.toThrow(/malformed/i)

    expect(importWidgetDb).not.toHaveBeenCalled() // no IndexedDB write
    expect(localStorage.getItem('nexow-theme')).toBe('light') // no localStorage wipe
    expect(wasImportTorn()).toBe(false) // and we didn't even open the window
  })

  it('parseBundle rejects a corrupt file rather than casting it through', () => {
    const corrupt = JSON.stringify({ format: 'nexow-backup', bundleVersion: 1, widgets: { widgets: 'nope' } })
    expect(() => parseBundle(corrupt)).toThrow(/malformed/i)
  })

  it('parseBundle still accepts a valid file', () => {
    expect(() => parseBundle(JSON.stringify(good()))).not.toThrow()
  })
})

describe('a torn import is detectable', () => {
  it('leaves the marker set when the import dies mid-way', async () => {
    importWidgetDb.mockImplementation(async () => {
      throw new Error('QuotaExceededError')
    })

    await expect(importBundle(good())).rejects.toThrow(/Quota/)

    // The device is now half-replaced. The next boot must be able to tell.
    expect(wasImportTorn()).toBe(true)
  })

  it('clears the marker on a clean import', async () => {
    await importBundle(good())
    expect(wasImportTorn()).toBe(false)
  })

  it('the marker never travels inside a bundle', async () => {
    // It lives under the `nexow-sync-` prefix, which app/backup excludes from dumpLocal —
    // otherwise one device's torn-import flag would sync to every other device.
    importWidgetDb.mockImplementation(async () => {
      throw new Error('boom')
    })
    await expect(importBundle(good())).rejects.toThrow()
    const key = Object.keys(localStorage).find((k) => k.includes('import-inflight'))
    expect(key).toMatch(/^nexow-sync-/)
    clearImportTornMarker()
    expect(wasImportTorn()).toBe(false)
  })
})
