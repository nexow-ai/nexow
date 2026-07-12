// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '../../app/sync'
import { decideSyncOperation, type SyncMachineInput } from '../../app/sync/machine'

function emptyBundle(): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: Date.now(),
    includesSecrets: false,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  }
}

function bundleWithWidget(widgetId: string): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: Date.now(),
    includesSecrets: false,
    local: {},
    widgets: { widgets: [{ widgetId, name: `Widget ${widgetId}` } as never], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  }
}

describe('Scenario: Empty Local → Pull Cloud (with Realtime Sync Default ON)', () => {
  it('should pull when local is empty and cloud is ahead', async () => {
    // Fresh device or cleared storage: local empty, cloud has widgets
    const op = await decideSyncOperation({
      bundle: emptyBundle(),
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty',
      baselineChecksum: null,
      localRevision: 0,
      meta: {
        revision: 3,
        checksum: 'cloud-has-widgets',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/3-uuid.json',
        bundle_version: 1
      }
    })

    expect(op.type).toBe('pull')
  })

  it('stays idle when both local and cloud are empty', async () => {
    const op = await decideSyncOperation({
      bundle: emptyBundle(),
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty',
      baselineChecksum: null,
      localRevision: 0,
      meta: {
        revision: 0,
        checksum: 'empty',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: null,
        bundle_version: 1
      }
    })

    expect(op.type).toBe('idle')
  })

  it('stays idle when local is empty and cloud is at adopted revision', async () => {
    // Device was synced at rev 5, then cleared storage, hasn't re-synced
    const op = await decideSyncOperation({
      bundle: emptyBundle(),
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty',
      baselineChecksum: 'prev-content', // Has baseline from previous sync
      localRevision: 5, // Adopted rev 5
      meta: {
        revision: 5, // Cloud still at rev 5
        checksum: 'prev-content',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/5-uuid.json',
        bundle_version: 1
      }
    })

    expect(op.type).toBe('idle')
  })

  it('scenario: device 1 syncs first, device 2 joins and pulls', async () => {
    // Boot 1 (Device 1): Has widgets, cloud is empty
    const step1_dev1 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'device1-check',
      baselineChecksum: null,
      localRevision: 0,
      meta: null
    })
    expect(step1_dev1.type).toBe('establish')

    // Device 1 pushes: cloud now at rev 1 with w1

    // Boot 1 (Device 2): Same user, new device, empty local
    const step1_dev2 = await decideSyncOperation({
      bundle: emptyBundle(),
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty',
      baselineChecksum: null,
      localRevision: 0,
      meta: {
        revision: 1,
        checksum: 'device1-check',
        updated_at: null,
        device_id: 'device-2',
        includes_secrets: false,
        storage_path: 'user-1/1-uuid.json',
        bundle_version: 1
      }
    })
    expect(step1_dev2.type).toBe('pull')

    // Device 2 pulls: cloud widget (w1) now imported locally, device reloaded
    // Boot 2 (Device 2): Local now has w1 (from cloud), baseline recorded
    const step2_dev2 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'), // Pulled from cloud
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'device1-check',
      baselineChecksum: 'device1-check',
      localRevision: 1,
      meta: {
        revision: 1,
        checksum: 'device1-check',
        updated_at: null,
        device_id: 'device-2',
        includes_secrets: false,
        storage_path: 'user-1/1-uuid.json',
        bundle_version: 1
      }
    })
    expect(step2_dev2.type).toBe('idle')
  })

  it('pull + reload loop is guarded: second attempt same revision converges', async () => {
    // Scenario: Pull triggers reload, reconcile runs again on boot
    // Without the guard, would pull the same revision twice → loop

    // Boot 1: Cloud at rev 5, local empty → pull needed
    const step1 = await decideSyncOperation({
      bundle: emptyBundle(),
      localHasContent: false,
      localHasSyncableState: false,
      localChecksum: 'empty',
      baselineChecksum: null,
      localRevision: 0,
      meta: {
        revision: 5,
        checksum: 'cloud-check-5',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/5-uuid.json',
        bundle_version: 1
      }
    })
    expect(step1.type).toBe('pull')

    // Execution would:
    // 1. Download cloud snapshot at rev 5
    // 2. Import it locally
    // 3. Reload page
    // 4. Reconcile runs again on post-reload boot

    // Boot 2 (post-reload): Now local has cloud content, but we need to detect
    // we already pulled this revision. The guard is sessionStorage-based
    // (nexow-sync-pull-reload), which survived the reload.

    // On the post-reload reconcile, if alreadyPulledReload(5) returns true,
    // we should converge (record baseline) rather than re-pull.

    // For this test, we show that the state is consistent:
    const step2 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'), // Cloud's content, now imported
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'cloud-check-5',
      baselineChecksum: 'cloud-check-5', // Baseline recorded by convergeToRevision
      localRevision: 5, // Same as cloud
      meta: {
        revision: 5, // Cloud still at 5
        checksum: 'cloud-check-5',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/5-uuid.json',
        bundle_version: 1
      }
    })
    // Not 'pull' again — it's 'idle' because we already have the content
    expect(step2.type).toBe('idle')
  })

  it('realtime sync: peer pushes new revision, this device pulls live', async () => {
    // Device 2 and Device 1 both signed in, both clean
    // Device 1 edits, pushes to rev 2
    // Realtime UPDATE fires on device 2
    // Device 2 is clean (nothing unsynced), so it can live-pull

    // Boot: Device 2, clean state, baseline at rev 1
    const step1 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1',
      baselineChecksum: 'check-1',
      localRevision: 1,
      meta: {
        revision: 1,
        checksum: 'check-1',
        updated_at: null,
        device_id: 'device-2',
        includes_secrets: false,
        storage_path: 'user-1/1-uuid.json',
        bundle_version: 1
      }
    })
    expect(step1.type).toBe('idle') // Clean

    // Realtime UPDATE: device-1 pushed rev 2
    // On realtime trigger, device 2 checks: meta now shows rev 2

    const step2 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'), // Local unchanged
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'check-1',
      baselineChecksum: 'check-1',
      localRevision: 1,
      meta: {
        revision: 2, // Device 1 pushed
        checksum: 'check-1-updated', // But checksum same (maybe just order)
        updated_at: null,
        device_id: 'device-2',
        includes_secrets: false,
        storage_path: 'user-1/2-uuid.json',
        bundle_version: 1
      }
    })
    // Device 2 is clean (baseline == local), cloud moved ahead
    // → pull (live-pull in realtime mode)
    expect(step2.type).toBe('pull')
  })
})
