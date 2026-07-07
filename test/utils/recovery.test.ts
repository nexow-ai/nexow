// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  saveRecoverySnapshot,
  getRecoverySnapshot,
  openRecoveryBundle,
  clearRecoverySnapshot
} from '~/backup/recovery'
import { isSealed } from '~/utils/security/deviceVault'
import type { BackupBundle } from '~/backup'

const conn = { id: 'c1', venueId: 'binance', credentials: { apiKey: 'SECRET-KEY' } } as never

function bundle(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: true,
    local: { 'nexow:workspaces:v1': '{}' },
    widgets: { widgets: [{ widgetId: 'w' } as never], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [conn],
    secrets: [{ name: 'anthropic', value: 'sk-SECRET' }],
    ...overrides
  }
}

// One test to avoid the per-test IndexedDB reset (test/setup swaps IDBFactory in
// beforeEach) racing the recovery + deviceVault cached connections/key.
describe('recovery snapshot store', () => {
  it('seals credentials at rest, round-trips via openRecoveryBundle, and keeps only the latest', async () => {
    expect(await getRecoverySnapshot()).toBeNull()

    const saved = await saveRecoverySnapshot(bundle({ exportedAt: 111 }))
    expect(saved).not.toBeNull()

    const snap = await getRecoverySnapshot()
    expect(snap).not.toBeNull()
    // Non-secret data stays as-is.
    expect(snap!.bundle.widgets.widgets).toHaveLength(1)
    // Credentials are NOT stored in plaintext — inline arrays emptied, sealed envelope present.
    expect(snap!.bundle.connections).toEqual([])
    expect(snap!.bundle.secrets).toEqual([])
    expect(isSealed(snap!.credentialsSealed)).toBe(true)
    expect(JSON.stringify(snap)).not.toContain('SECRET-KEY')
    expect(JSON.stringify(snap)).not.toContain('sk-SECRET')

    // Opening restores the exact plaintext credentials for the import.
    const full = await openRecoveryBundle(snap!)
    expect(full.connections).toHaveLength(1)
    expect((full.connections[0] as unknown as typeof conn).credentials.apiKey).toBe('SECRET-KEY')
    expect(full.secrets).toEqual([{ name: 'anthropic', value: 'sk-SECRET' }])
    expect(full.includesSecrets).toBe(true)

    // A second save overwrites (single-slot undo, not a history).
    await saveRecoverySnapshot(bundle({ exportedAt: 222 }))
    expect((await getRecoverySnapshot())!.bundle.exportedAt).toBe(222)

    await clearRecoverySnapshot()
    expect(await getRecoverySnapshot()).toBeNull()

    // A snapshot with no credentials seals nothing and opens back cleanly.
    const noCreds = await saveRecoverySnapshot(bundle({ connections: [], secrets: [] }))
    expect(noCreds!.credentialsSealed).toBeUndefined()
    const opened = await openRecoveryBundle(noCreds!)
    expect(opened.includesSecrets).toBe(true) // empty arrays → importBundle clears (pre-pull had none)
    expect(opened.connections).toEqual([])
    await clearRecoverySnapshot()
  })
})
