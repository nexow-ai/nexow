// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '../../app/sync'
import { decideSyncOperation, type SyncMachineInput } from '../../app/sync/machine'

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

describe('Scenario: User Has Cloud Storage + Untracked Local Changes', () => {
  it('should pull when only cloud moved since baseline (fast-forward)', async () => {
    // Baseline: Both at checksum 'base'
    // Cloud moved to 'cloud-new', local still 'base'
    const op = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'base',
      baselineChecksum: 'base', // Local unchanged
      localRevision: 5,
      meta: {
        revision: 10, // Cloud moved ahead
        checksum: 'cloud-new',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/10-uuid.json',
        bundle_version: 1
      }
    })

    expect(op.type).toBe('pull')
  })

  it('should push when only local moved since baseline (fast-forward)', async () => {
    // Baseline: Both at checksum 'base'
    // Local moved to 'local-new', cloud still 'base'
    const op = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'local-new',
      baselineChecksum: 'base', // Local changed
      localRevision: 5,
      meta: {
        revision: 5, // Cloud unchanged
        checksum: 'base',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/5-uuid.json',
        bundle_version: 1
      }
    })

    expect(op.type).toBe('push')
    if (op.type === 'push') {
      expect(op.expectedRev).toBe(5)
    }
  })

  it('should prompt for merge when both local and cloud changed (conflict)', async () => {
    // Baseline: Both at checksum 'base'
    // Local moved to 'local-new', cloud moved to 'cloud-new'
    const op = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'local-new',
      baselineChecksum: 'base',
      localRevision: 5,
      meta: {
        revision: 10, // Cloud also moved
        checksum: 'cloud-new',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/10-uuid.json',
        bundle_version: 1
      }
    })

    expect(op.type).toBe('prompt')
  })

  it('scenario: pull → adopt cloud → clean', async () => {
    // Boot 1: Cloud moved to rev 10, local at baseline rev 5
    const step1 = await decideSyncOperation({
      bundle: bundleWithWidget('w1-local'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'base',
      baselineChecksum: 'base',
      localRevision: 5,
      meta: {
        revision: 10,
        checksum: 'cloud-new',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/10-uuid.json',
        bundle_version: 1
      }
    })
    expect(step1.type).toBe('pull')

    // After pull: cloud snapshot downloaded & imported, device reloaded
    // Boot 2: Local now has cloud's widget (w2), baseline recorded
    const step2 = await decideSyncOperation({
      bundle: bundleWithWidget('w2-cloud'), // Cloud's widget, now imported locally
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'cloud-new', // Matches cloud now
      baselineChecksum: 'cloud-new', // Baseline updated
      localRevision: 10,
      meta: {
        revision: 10,
        checksum: 'cloud-new',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/10-uuid.json',
        bundle_version: 1
      }
    })
    expect(step2.type).toBe('idle')
  })

  it('scenario: genuine conflict → merge → resolved', async () => {
    // Boot 1: Both changed (conflict)
    const step1 = await decideSyncOperation({
      bundle: bundleWithWidget('w1-local'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'local-edit',
      baselineChecksum: 'base-old',
      localRevision: 5,
      meta: {
        revision: 7,
        checksum: 'cloud-edit',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/7-uuid.json',
        bundle_version: 1
      }
    })
    expect(step1.type).toBe('prompt') // Merge sheet opens

    // User resolves merge: pushes the merged result
    // After commitMerge: merged bundle pushed to rev 8, re-imported, reloaded
    // Boot 2: Merged state now baseline
    const mergedBundle: BackupBundle = {
      format: 'nexow-backup',
      bundleVersion: 1,
      exportedAt: Date.now(),
      includesSecrets: false,
      local: {},
      widgets: {
        widgets: [
          { widgetId: 'w1-local', name: 'Widget 1' } as never,
          { widgetId: 'w2-cloud', name: 'Widget 2' } as never
        ],
        logs: [],
        library: [],
        links: [],
        state: [],
        groups: [],
        usage: []
      },
      connections: [],
      secrets: []
    }
    const step2 = await decideSyncOperation({
      bundle: mergedBundle,
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'merged-check',
      baselineChecksum: 'merged-check',
      localRevision: 8,
      meta: {
        revision: 8,
        checksum: 'merged-check',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/8-uuid.json',
        bundle_version: 1
      }
    })
    expect(step2.type).toBe('idle')
  })

  it('no redundant merge on next boot after resolution', async () => {
    // Boot 1: After merge resolved and baseline updated
    const step1 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'resolved-check',
      baselineChecksum: 'resolved-check',
      localRevision: 8,
      meta: {
        revision: 8,
        checksum: 'resolved-check',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/8-uuid.json',
        bundle_version: 1
      }
    })
    // Should not prompt again — baseline matches both sides
    expect(step1.type).toBe('idle')

    // Boot 2: Same device, same state
    const step2 = await decideSyncOperation({
      bundle: bundleWithWidget('w1'),
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'resolved-check',
      baselineChecksum: 'resolved-check',
      localRevision: 8,
      meta: {
        revision: 8,
        checksum: 'resolved-check',
        updated_at: null,
        device_id: 'device-1',
        includes_secrets: false,
        storage_path: 'user-1/8-uuid.json',
        bundle_version: 1
      }
    })
    // Still idle — no repeating merge modal!
    expect(step2.type).toBe('idle')
  })
})
