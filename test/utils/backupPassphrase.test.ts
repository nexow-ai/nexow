// @vitest-environment node
//
// Passphrase encryption of a backup file's secret-bearing payload
// (app/backup/passphrase.ts) + the importBundle guard that refuses a still-sealed
// bundle. WebCrypto (PBKDF2 + AES-GCM) is available natively in the node env.

import { describe, it, expect } from 'vitest'
import {
  sealBundleWithPassphrase,
  openBundleWithPassphrase,
  bundleIsPassphraseSealed,
  WRONG_PASSPHRASE
} from '~/backup/passphrase'
import { importBundle, type BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'

const conn: Connection = {
  id: 'c-1',
  venueId: 'binance',
  label: 'Binance',
  environment: null,
  scope: 'both',
  credentials: { apiKey: 'AK-secret', secret: 'S-secret' },
  accounts: [],
  status: 'active',
  connectedAt: 0
}

const bundle = (over: Partial<BackupBundle> = {}): BackupBundle => ({
  format: 'nexow-backup',
  bundleVersion: 1,
  exportedAt: 0,
  includesSecrets: true,
  local: {},
  widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
  connections: [conn],
  secrets: [{ name: 'anthropic', value: 'sk-ant-secret' }],
  ...over
})

describe('backup passphrase seal/open', () => {
  it('encrypts connections + secrets into an envelope and round-trips with the right passphrase', async () => {
    const sealed = await sealBundleWithPassphrase(bundle(), 'correct horse battery staple')

    expect(bundleIsPassphraseSealed(sealed)).toBe(true)
    // Inline plaintext arrays are emptied; ciphertext holds the payload.
    expect(sealed.connections).toEqual([])
    expect(sealed.secrets).toEqual([])
    expect(sealed.secretsEnc?.kdf).toBe('PBKDF2')
    // The serialized file must not leak any secret material.
    const serialized = JSON.stringify(sealed)
    expect(serialized).not.toContain('AK-secret')
    expect(serialized).not.toContain('S-secret')
    expect(serialized).not.toContain('sk-ant-secret')

    const opened = await openBundleWithPassphrase(sealed, 'correct horse battery staple')
    expect(opened.secretsEnc).toBeUndefined()
    expect(opened.includesSecrets).toBe(true)
    expect(opened.connections).toEqual([conn])
    expect(opened.secrets).toEqual([{ name: 'anthropic', value: 'sk-ant-secret' }])
  })

  it('rejects a wrong passphrase with WRONG_PASSPHRASE (GCM auth failure)', async () => {
    const sealed = await sealBundleWithPassphrase(bundle(), 'right-one')
    await expect(openBundleWithPassphrase(sealed, 'wrong-one')).rejects.toThrow(WRONG_PASSPHRASE)
  })

  it('is a no-op when there are no secrets to protect', async () => {
    const empty = bundle({ includesSecrets: false, connections: [], secrets: [] })
    const sealed = await sealBundleWithPassphrase(empty, 'whatever')
    expect(sealed.secretsEnc).toBeUndefined()
    expect(bundleIsPassphraseSealed(sealed)).toBe(false)
  })

  it('importBundle refuses a still-sealed bundle instead of wiping local secrets', async () => {
    const sealed = await sealBundleWithPassphrase(bundle(), 'pw')
    await expect(importBundle(sealed)).rejects.toThrow(/passphrase-protected/i)
  })
})
