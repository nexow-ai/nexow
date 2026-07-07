// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { saveRecoverySnapshot, getRecoverySnapshot, clearRecoverySnapshot } from '~/backup/recovery'
import type { BackupBundle } from '~/backup'

function bundle(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: true,
    local: { 'nexow:workspaces:v1': '{}' },
    widgets: { widgets: [{ widgetId: 'w' } as never], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: [],
    ...overrides
  }
}

// One test to avoid the per-test IndexedDB reset (test/setup swaps IDBFactory in
// beforeEach) racing the recovery module's cached connection.
describe('recovery snapshot store', () => {
  it('round-trips save → get → clear and keeps only the latest', async () => {
    expect(await getRecoverySnapshot()).toBeNull()

    await saveRecoverySnapshot(bundle({ exportedAt: 111 }))
    let snap = await getRecoverySnapshot()
    expect(snap).not.toBeNull()
    expect(snap!.bundle.widgets.widgets).toHaveLength(1)
    expect(typeof snap!.savedAt).toBe('number')

    // A second save overwrites (single-slot undo, not a history).
    await saveRecoverySnapshot(bundle({ exportedAt: 222 }))
    snap = await getRecoverySnapshot()
    expect(snap!.bundle.exportedAt).toBe(222)

    await clearRecoverySnapshot()
    expect(await getRecoverySnapshot()).toBeNull()
  })
})
