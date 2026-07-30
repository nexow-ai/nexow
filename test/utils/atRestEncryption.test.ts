// @vitest-environment node
//
// Encryption-at-rest for the two client secret stores. The device key is cached in
// memory after first use (deviceVault), so it stays consistent even though
// test/setup.ts swaps the IndexedDB factory per test. To avoid the module-level
// db-connection cache pointing at a stale factory across tests, each store's
// integration lives in a SINGLE test that is the first (and only) toucher of that
// store — so the module's connection and this file's raw-inspection connection
// share the same factory.

import { describe, it, expect } from 'vitest'
import { openDB } from 'idb'
import { sealSecret, openSecret, isSealed } from '~/utils/security/deviceVault'
import { getSecret, setSecret, exportSecrets, importSecrets, sealLegacySecrets } from '~/utils/persistence/settingsDb'
import {
  saveConnection,
  listConnections,
  exportConnections,
  importConnections,
  sealLegacyConnections
} from '~/connections/connectionDb'
import type { Connection } from '~/connections/connectionTypes'

const conn = (over: Partial<Connection> = {}): Connection => ({
  id: 'c-1',
  venueId: 'binance',
  label: 'Binance',
  environment: null,
  scope: 'both',
  credentials: { apiKey: 'AK-123', secret: 'S-xyz' },
  accounts: [],
  status: 'active',
  connectedAt: 0,
  ...over
})

describe('deviceVault', () => {
  it('seals to ciphertext and opens back to plaintext', async () => {
    const sealed = await sealSecret('sk-ant-secret')
    expect(isSealed(sealed)).toBe(true)
    // The stored form must not contain the plaintext anywhere.
    expect(JSON.stringify(sealed)).not.toContain('sk-ant-secret')
    expect(sealed.ct).not.toBe('sk-ant-secret')
    expect(await openSecret(sealed)).toBe('sk-ant-secret')
  })

  it('rejects a tampered / foreign-key ciphertext instead of returning garbage', async () => {
    const sealed = await sealSecret('hello')
    await expect(openSecret({ ...sealed, ct: sealed.ct.slice(0, -4) + 'AAAA' })).rejects.toBeTruthy()
  })

  it('isSealed distinguishes envelopes from legacy plaintext', () => {
    expect(isSealed('plain-string')).toBe(false)
    expect(isSealed({ apiKey: 'AK' })).toBe(false)
    expect(isSealed({ _nxsealed: 1, ct: 'x', iv: 'y' })).toBe(true)
  })
})

describe('settingsDb at-rest', () => {
  it('stores ciphertext on disk, round-trips, and migrates legacy plaintext', async () => {
    await setSecret('anthropic', 'sk-ant-plaintext')

    // Peek at the RAW stored record — it must be a sealed envelope, never the key.
    const raw = await openDB('nexow-settings', 1, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('secrets')) d.createObjectStore('secrets')
      }
    })
    const stored = await raw.get('secrets', 'anthropic')
    expect(isSealed(stored)).toBe(true)
    expect(JSON.stringify(stored)).not.toContain('sk-ant-plaintext')

    // Reads transparently decrypt.
    expect(await getSecret('anthropic')).toBe('sk-ant-plaintext')

    // Export crosses the boundary in plaintext (device-bound key can't restore
    // elsewhere), and import re-seals.
    expect(await exportSecrets()).toEqual([{ name: 'anthropic', value: 'sk-ant-plaintext' }])
    await importSecrets([{ name: 'imported', value: 'sk-imported' }])
    expect(isSealed(await raw.get('secrets', 'imported'))).toBe(true)
    expect(await getSecret('imported')).toBe('sk-imported')

    // A legacy plaintext record (written before encryption existed) still reads,
    // and the migration sweep seals it.
    await raw.put('secrets', 'sk-legacy-plain', 'legacy')
    expect(await getSecret('legacy')).toBe('sk-legacy-plain')
    await sealLegacySecrets()
    const migrated = await raw.get('secrets', 'legacy')
    expect(isSealed(migrated)).toBe(true)
    expect(await getSecret('legacy')).toBe('sk-legacy-plain')
  })
})

describe('connectionDb at-rest', () => {
  it('seals only credentials, keeps venueId indexable, round-trips, migrates legacy', async () => {
    await saveConnection(conn({ id: 'c-live', venueId: 'binance', credentials: { apiKey: 'AK-live', secret: 'S-live' } }))

    const raw = await openDB('nexow-connectors', 2, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('connections')) {
          const s = d.createObjectStore('connections', { keyPath: 'id' })
          s.createIndex('venueId', 'venueId')
        }
      }
    })
    const stored = await raw.get('connections', 'c-live')
    // credentials sealed; structural fields (venueId/label) left clear so the index works.
    expect(isSealed(stored.credentials)).toBe(true)
    expect(stored.venueId).toBe('binance')
    expect(JSON.stringify(stored)).not.toContain('AK-live')
    expect(JSON.stringify(stored)).not.toContain('S-live')

    // Read path decrypts.
    const got = (await listConnections())[0]!
    expect(got.credentials).toEqual({ apiKey: 'AK-live', secret: 'S-live' })

    // Export is plaintext; import re-seals.
    const exported = await exportConnections()
    expect(exported[0]!.credentials).toEqual({ apiKey: 'AK-live', secret: 'S-live' })
    await importConnections([conn({ id: 'c-imp', venueId: 'kraken', credentials: { apiKey: 'AK-imp' } })])
    expect(isSealed((await raw.get('connections', 'c-imp')).credentials)).toBe(true)
    const kraken = (await listConnections()).find((c) => c.id === 'c-imp')
    expect(kraken!.credentials).toEqual({ apiKey: 'AK-imp' })

    // Legacy record with plaintext credentials reads fine, then the sweep seals it.
    await raw.put('connections', conn({ id: 'c-legacy', venueId: 'oanda', credentials: { apiKey: 'AK-legacy' } }))
    const legacyRead = (await listConnections()).find((c) => c.id === 'c-legacy')
    expect(legacyRead!.credentials).toEqual({ apiKey: 'AK-legacy' })
    await sealLegacyConnections()
    expect(isSealed((await raw.get('connections', 'c-legacy')).credentials)).toBe(true)
  })
})
