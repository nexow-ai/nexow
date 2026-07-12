// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { BackupBundle, SyncMeta } from '../../app/sync'
import { decideSyncOperation, type SyncMachineInput } from '../../app/sync/machine'

function bundleWithContent(): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: Date.now(),
    includesSecrets: false,
    local: { 'nexow:layout': 'grid' },
    widgets: { widgets: [{ widgetId: 'w1', name: 'Widget 1' } as never], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  }
}

describe('Scenario: New User + Empty Cloud', () => {
  it('should prompt to establish when local has content and cloud is empty', async () => {
    // Device boots with local widgets, never synced before
    const input: SyncMachineInput = {
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'local-widgets-abc',
      baselineChecksum: null, // No baseline: never synced
      localRevision: 0,
      meta: null // Cloud is empty
    }

    const op = await decideSyncOperation(input)

    expect(op.type).toBe('establish')
    expect(op).toHaveProperty('bundle')
    expect(op).toHaveProperty('checksum', 'local-widgets-abc')
  })

  it('scenario: user confirms → push local → cloud now has rev 1', async () => {
    // Step 1: Detect establish is needed
    const step1 = await decideSyncOperation({
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1',
      baselineChecksum: null,
      localRevision: 0,
      meta: null
    })
    expect(step1.type).toBe('establish')

    // Step 2: After push succeeds, baseline is recorded and we're clean
    const step2 = await decideSyncOperation({
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1', // Unchanged
      baselineChecksum: 'check-1', // Now we have a baseline!
      localRevision: 1, // Cloud now at rev 1
      meta: {
        revision: 1,
        checksum: 'check-1',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/1-uuid.json',
        bundle_version: 1
      }
    })
    expect(step2.type).toBe('idle')
  })

  it('scenario: user dismisses → adopt empty cloud', async () => {
    // Step 1: Establish detected
    const step1 = await decideSyncOperation({
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1',
      baselineChecksum: null,
      localRevision: 0,
      meta: null
    })
    expect(step1.type).toBe('establish')

    // Step 2: User dismisses → adopt the empty cloud (if it existed)
    // This would wipe local data, so we record baseline as empty
    const emptyBundle: BackupBundle = {
      format: 'nexow-backup',
      bundleVersion: 1,
      exportedAt: Date.now(),
      includesSecrets: false,
      local: {},
      widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
      connections: [],
      secrets: []
    }

    const step2 = await decideSyncOperation({
      bundle: emptyBundle,
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty-check',
      baselineChecksum: 'empty-check',
      localRevision: 0, // Cloud created empty snapshot at rev 0
      meta: {
        revision: 0,
        checksum: 'empty-check',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: null,
        bundle_version: 1
      }
    })
    // After adopting empty cloud, we're idle
    expect(step2.type).toBe('idle')
  })

  it('no redundant establish on reload (baseline fast-forwards)', async () => {
    // Boot 1: Device has widgets, cloud empty → 'establish'
    const op1 = await decideSyncOperation({
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1',
      baselineChecksum: null,
      localRevision: 0,
      meta: null
    })
    expect(op1.type).toBe('establish')

    // Establish succeeds, baseline recorded: revision 1, checksum 'check-1'

    // Boot 2: Same device, same widgets, cloud now has rev 1
    const op2 = await decideSyncOperation({
      bundle: bundleWithContent(),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1', // Unchanged
      baselineChecksum: 'check-1', // Baseline exists and matches!
      localRevision: 1,
      meta: {
        revision: 1,
        checksum: 'check-1',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/1-uuid.json',
        bundle_version: 1
      }
    })
    // Not 'establish' — it's 'idle' because baseline and cloud match
    expect(op2.type).toBe('idle')
  })
})
