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
import { assertImportable, parseBundle, importBundle, wipeLocalData, wasImportTorn, clearImportTornMarker, type BackupBundle } from '~/backup'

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

describe('storage move acceptance during a device wipe', () => {
  it('keeps active owner move flags through migration and removes expired or malformed leftovers', async () => {
    const active = 'nexow-sync-widget-move:owner-a', expired = 'nexow-sync-widget-move:owner-b', malformed = 'nexow-sync-widget-move:owner-c'
    const held = JSON.stringify({ id: 'active-move', expiresAt: Date.now() + 120_000 })
    localStorage.setItem(active, held)
    localStorage.setItem(expired, JSON.stringify({ id: 'old-move', expiresAt: Date.now() - 1 }))
    localStorage.setItem(malformed, '{broken')
    localStorage.setItem('nexow-sync-obsolete', 'old bookkeeping')
    await wipeLocalData()
    expect(localStorage.getItem(active)).toBe(held)
    expect(localStorage.getItem(expired)).toBeNull()
    expect(localStorage.getItem(malformed)).toBeNull()
    expect(localStorage.getItem('nexow-sync-obsolete')).toBeNull()
  })

  it('preserves owner-scoped refused payloads across ordinary cleanup for reauthentication', async () => {
    const terminal = ['owner-a', 'owner-b'].map(userId => ({
      userId, collection: 'state', docId: 'widget', data: { widgetId: 'widget', state: { input: userId + ' accepted draft', enabled: false } },
      rejected: { code: '22000', status: 400, message: 'Server rejected this content' }
    }))
    const encoded = JSON.stringify(terminal)
    localStorage.setItem('nexow-sync-outbox', encoded)
    localStorage.setItem('nexow-sync-rejected', JSON.stringify([{ message: 'diagnostic only' }]))
    await wipeLocalData()
    // Keep both owners' recovery bytes without applying either payload to the
    // active account. Owner-matched replay and terminal classification belong
    // to the outbox; this protects its destructive cleanup boundary.
    expect(localStorage.getItem('nexow-sync-outbox')).toBe(encoded)
    expect(localStorage.getItem('nexow-sync-rejected')).toBeNull()
  })

  it('removes an ordinary outbox journal when no terminal recovery exists', async () => {
    localStorage.setItem('nexow-sync-outbox', JSON.stringify([{
      userId: 'owner-a', collection: 'state', docId: 'widget', data: { widgetId: 'widget', state: { input: 'ordinary queued write' } }
    }]))
    await wipeLocalData()
    expect(localStorage.getItem('nexow-sync-outbox')).toBeNull()
  })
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
