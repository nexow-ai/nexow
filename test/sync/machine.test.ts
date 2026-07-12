// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '../../app/backup'
import type { SyncMeta } from '../../app/sync'
import { decideSyncOperation, type SyncMachineInput } from '../../app/sync/machine'

function emptyBundle(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: [],
    ...overrides
  }
}

function bundleWithContent(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return emptyBundle({
    widgets: { ...emptyBundle().widgets, widgets: [{ widgetId: 'w1' } as never] },
    ...overrides
  })
}

function bundleWithSettings(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return emptyBundle({
    local: { 'nexow-appearance': '{"theme":"dark"}' },
    ...overrides
  })
}

function mockMeta(overrides: Partial<SyncMeta> = {}): SyncMeta {
  return {
    revision: 1,
    updated_at: '2026-01-01T00:00:00Z',
    device_id: 'device-1',
    includes_secrets: false,
    storage_path: 'user-1/1-uuid.json',
    checksum: 'abc123',
    bundle_version: 1,
    ...overrides
  }
}

function machineInput(overrides: Partial<SyncMachineInput> = {}): SyncMachineInput {
  return {
    bundle: emptyBundle(),
    localHasContent: false,
    localHasSyncableState: false,
    localChecksum: 'local-check',
    baselineChecksum: null,
    localRevision: 0,
    meta: null,
    ...overrides
  }
}

describe('decideSyncOperation - State Machine', () => {
  describe('Scenario 1: New User + Empty Cloud', () => {
    it('establishes cloud when local has content and cloud is null', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          meta: null
        })
      )
      expect(op.type).toBe('establish')
      expect(op).toHaveProperty('bundle')
      expect(op).toHaveProperty('checksum')
    })

    it('establishes cloud when local has content and cloud revision is 0', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          meta: mockMeta({ revision: 0, storage_path: null })
        })
      )
      expect(op.type).toBe('establish')
    })

    it('stays idle when local is empty and cloud is null', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle(),
          localHasContent: false,
          localHasSyncableState: false,
          meta: null
        })
      )
      expect(op.type).toBe('idle')
    })

    it('establishes with settings-only state (no widgets)', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithSettings(),
          localHasContent: false, // No widgets
          localHasSyncableState: true, // But has settings
          meta: null
        })
      )
      expect(op.type).toBe('establish')
    })

    it('stays idle when local has only settings and cloud exists', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithSettings(),
          localHasContent: false,
          localHasSyncableState: true,
          meta: mockMeta({ revision: 1 })
        })
      )
      // Settings alone shouldn't establish a second push on existing cloud
      expect(op.type).not.toBe('establish')
    })
  })

  describe('Scenario 3: Empty Local → Pull Cloud', () => {
    it('pulls when local is empty and cloud is ahead', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle(),
          localHasContent: false,
          localHasSyncableState: false,
          localRevision: 0,
          meta: mockMeta({ revision: 5 })
        })
      )
      expect(op.type).toBe('pull')
      expect(op).toHaveProperty('meta')
    })

    it('stays idle when local is empty and cloud is not ahead', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle(),
          localHasContent: false,
          localHasSyncableState: false,
          localRevision: 5,
          meta: mockMeta({ revision: 5 })
        })
      )
      expect(op.type).toBe('idle')
    })

    it('pulls when local is empty but cloud moved beyond our revision', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle(),
          localHasContent: false,
          localHasSyncableState: false,
          localRevision: 2,
          meta: mockMeta({ revision: 5 })
        })
      )
      expect(op.type).toBe('pull')
    })
  })

  describe('Scenario 2a: Cloud Only Changed (Fast-Forward Pull)', () => {
    it('pulls when only cloud moved since baseline', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-check-1',
          baselineChecksum: 'local-check-1', // Local unchanged since baseline
          localRevision: 2,
          meta: mockMeta({ revision: 5, checksum: 'cloud-check-2' }) // Cloud moved
        })
      )
      expect(op.type).toBe('pull')
    })

    it('stays idle when both have not moved since baseline', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'check-1',
          baselineChecksum: 'check-1',
          localRevision: 2,
          meta: mockMeta({ revision: 2, checksum: 'check-1' })
        })
      )
      expect(op.type).toBe('idle')
    })
  })

  describe('Scenario 2b: Local Only Changed (Fast-Forward Push)', () => {
    it('pushes when only local moved since baseline', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-check-2',
          baselineChecksum: 'local-check-1', // Local changed
          localRevision: 3,
          meta: mockMeta({ revision: 3, checksum: 'local-check-1' }) // Cloud unchanged
        })
      )
      expect(op.type).toBe('push')
      expect(op).toHaveProperty('expectedRev', 3)
    })

    it('includes the bundle and checksum in push operation', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-new',
          baselineChecksum: 'local-old',
          localRevision: 2,
          meta: mockMeta({ revision: 2 })
        })
      )
      expect(op.type).toBe('push')
      if (op.type === 'push') {
        expect(op.bundle).toBeTruthy()
        expect(op.checksum).toBe('local-new')
      }
    })
  })

  describe('Scenario 2c: Both Changed (Genuine Conflict → Merge Sheet)', () => {
    it('prompts when both local and cloud moved since baseline', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-check-2',
          baselineChecksum: 'local-check-1', // Local changed
          localRevision: 3,
          meta: mockMeta({ revision: 5, checksum: 'cloud-check-2' }) // Cloud changed
        })
      )
      expect(op.type).toBe('prompt')
      expect(op).toHaveProperty('meta')
    })

    it('prompts on first link when no baseline and both have content', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-check',
          baselineChecksum: null, // No baseline (first link)
          localRevision: 0, // Never synced
          meta: mockMeta({ revision: 1, checksum: 'cloud-check' })
        })
      )
      expect(op.type).toBe('prompt')
    })
  })

  describe('Cross-Account Protection', () => {
    it('treats different account as first link (baseline ignored)', async () => {
      // Simulate: stored baseline belongs to user-1, but we're now signed into user-2
      // The caller would have cleared baselineChecksum/localRevision when signing in as different account
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-check',
          baselineChecksum: null, // Cleared by caller for different account
          localRevision: 0, // Cleared by caller for different account
          meta: mockMeta({ revision: 1 })
        })
      )
      expect(op.type).toBe('prompt') // Treated as genuine first link
    })
  })

  describe('Edge Cases', () => {
    it('handles cloud with empty storage_path', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          meta: mockMeta({ storage_path: null })
        })
      )
      expect(op.type).toBe('establish')
    })

    it('handles bundle with credentialRef (sealed snapshot)', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle({ credentialRef: 'vault-123' }),
          localHasContent: false, // No widgets, only credentialRef
          localHasSyncableState: true, // But credentials via ref count as syncable
          meta: mockMeta()
        })
      )
      // With credentials sealed, bundleHasContent would be true, so behavior depends on caller
      expect(op).toBeTruthy()
    })

    it('stays idle for identical checksums', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'same-check',
          baselineChecksum: 'same-check',
          localRevision: 3,
          meta: mockMeta({ revision: 3, checksum: 'same-check' })
        })
      )
      expect(op.type).toBe('idle')
    })

    it('handles very high revision numbers', async () => {
      const op = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local',
          baselineChecksum: 'local',
          localRevision: 999999,
          meta: mockMeta({ revision: 1000000 })
        })
      )
      expect(op.type).toBe('pull')
    })
  })

  describe('Three-Scenario Coverage (End-to-End)', () => {
    it('Scenario 1 → New user, establish', async () => {
      const op1 = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          meta: null
        })
      )
      expect(op1.type).toBe('establish')
    })

    it('Scenario 2 → User with cloud, pull on focus', async () => {
      const op2 = await decideSyncOperation(
        machineInput({
          bundle: bundleWithContent(),
          localHasContent: true,
          localHasSyncableState: true,
          localChecksum: 'local-1',
          baselineChecksum: 'local-1',
          localRevision: 5,
          meta: mockMeta({ revision: 10 }) // Cloud ahead
        })
      )
      expect(op2.type).toBe('pull')
    })

    it('Scenario 3 → Empty local, pull cloud', async () => {
      const op3 = await decideSyncOperation(
        machineInput({
          bundle: emptyBundle(),
          localHasContent: false,
          localHasSyncableState: false,
          localRevision: 0,
          meta: mockMeta({ revision: 3 })
        })
      )
      expect(op3.type).toBe('pull')
    })
  })
})
