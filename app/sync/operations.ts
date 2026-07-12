// Sync operations: execute the actions decided by the state machine.
//
// Each operation is an async function that performs the actual I/O (push, pull,
// import, etc.) and updates the sync state. Called by the orchestrator (useSync)
// after decideSyncOperation routes the action.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { BackupBundle } from '../backup'
import { importBundle } from '../backup'
import type { SyncMeta, PushResult, PullResult } from './index'
import { pushSnapshot, pullSnapshot, bundleChecksum, bundleHasContent } from './index'
import { sealForCloud, openFromCloud } from './credentials'

export interface ExecuteOpContext {
  client: SupabaseClient
  userId: string
  deviceId: string
  includeSecrets: boolean
  syncSecretsRef?: { value: boolean }
}

export interface ExecuteOpCallbacks {
  onStatusChange: (status: 'idle' | 'syncing' | 'error') => void
  onError: (error: Error | string) => void
  onSuccess: (meta: SyncMeta) => void
  recordBaseline: (bundle: BackupBundle, accountId: string, revision: number) => void
  touchSynced: () => void
  setMergeOpen: (open: boolean) => void
  showEstablishModal: (bundle: BackupBundle, checksum: string) => void
  openMergeSheet: (meta: SyncMeta) => Promise<void>
  reload: () => void
  saveRecoverySnapshot: (bundle: BackupBundle) => Promise<void>
  pruneVaultExcept: (credentialRef?: string) => Promise<void>
}

/**
 * Establish: Push local snapshot to seed the cloud.
 * Called when: New user with local content, empty cloud.
 * User must confirm via EstablishSyncModal first.
 */
export async function executeEstablish(
  ctx: ExecuteOpContext,
  cbs: ExecuteOpCallbacks,
  bundle: BackupBundle,
  checksum: string
): Promise<void> {
  cbs.onStatusChange('syncing')
  try {
    const upload = await sealForCloud(bundle)
    const res = await pushSnapshot({
      client: ctx.client,
      userId: ctx.userId,
      expectedRevision: 0, // Seed from revision 0
      includeSecrets: ctx.includeSecrets,
      deviceId: ctx.deviceId,
      bundle: upload,
      checksum
    })
    if (res.ok) {
      cbs.recordBaseline(bundle, ctx.userId, res.revision)
      cbs.touchSynced()
      await cbs.pruneVaultExcept(upload.credentialRef)
      cbs.onStatusChange('idle')
      cbs.onSuccess({ revision: res.revision, checksum: res.checksum } as SyncMeta)
    } else if (res.conflict) {
      // Another device pushed → open merge
      const meta = await pullMeta(ctx.client, ctx.userId)
      if (meta) await cbs.openMergeSheet(meta)
    } else {
      cbs.onError(res.error || 'Failed to establish cloud sync')
    }
  } catch (e) {
    cbs.onError(e instanceof Error ? e : String(e))
  }
}

/**
 * Adopt: Record the cloud revision without pushing.
 * Called when: Local and cloud are identical (checksums match).
 */
export async function executeAdopt(
  ctx: ExecuteOpContext,
  cbs: ExecuteOpCallbacks,
  meta: SyncMeta,
  bundle: BackupBundle
): Promise<void> {
  cbs.recordBaseline(bundle, ctx.userId, meta.revision)
  cbs.touchSynced()
  cbs.onStatusChange('idle')
  cbs.onSuccess(meta)
}

/**
 * Pull: Download cloud snapshot and replace local state.
 * Called when: Cloud moved ahead (fast-forward or after merge resolution).
 * Loop-guarded: doesn't pull the same revision twice in one session.
 * Empty-guarded: refuses to pull empty remote over populated local.
 */
export async function executePull(
  ctx: ExecuteOpContext,
  cbs: ExecuteOpCallbacks,
  meta: SyncMeta,
  force?: boolean
): Promise<void> {
  cbs.onStatusChange('syncing')
  try {
    // Download cloud, import, reload (with guards).
    const localBundle = await buildSnapshot(ctx.includeSecrets)
    const localHasContent = bundleHasContent(localBundle)
    if (localHasContent) {
      await cbs.saveRecoverySnapshot(localBundle)
    }
    const refuseEmpty = !force && localHasContent
    const res = await pullSnapshot(ctx.client, meta, { refuseEmpty, unseal: openFromCloud })
    if (!res.ok) {
      if (res.refusedEmpty) {
        // Cloud is empty but we have content — open merge instead
        cbs.setMergeOpen(true)
        await cbs.openMergeSheet(meta)
        return
      }
      if (res.missingObject) {
        // Cloud object pruned/RLS-hidden — skip quietly
        cbs.onStatusChange('idle')
        return
      }
      cbs.onError(res.error || 'Failed to pull snapshot')
      return
    }
    // Mark this revision as pulled (prevent reload loop) and reload.
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('nexow-sync-pull-reload', String(meta.revision))
    }
    cbs.recordBaseline(await buildSnapshot(ctx.includeSecrets), ctx.userId, meta.revision)
    cbs.touchSynced()
    cbs.reload()
  } catch (e) {
    cbs.onError(e instanceof Error ? e : String(e))
  }
}

/**
 * Push: Upload local snapshot to cloud.
 * Called when: Local moved ahead (fast-forward or after merge resolution).
 * CAS: Compare-and-swap against expected revision to prevent clobbering.
 * On conflict: Opens merge sheet for reconciliation.
 */
export async function executePush(
  ctx: ExecuteOpContext,
  cbs: ExecuteOpCallbacks,
  bundle: BackupBundle,
  checksum: string,
  expectedRev: number
): Promise<void> {
  cbs.onStatusChange('syncing')
  try {
    const upload = await sealForCloud(bundle)
    const res = await pushSnapshot({
      client: ctx.client,
      userId: ctx.userId,
      expectedRevision: expectedRev,
      includeSecrets: ctx.includeSecrets,
      deviceId: ctx.deviceId,
      bundle: upload,
      checksum
    })
    if (res.ok) {
      cbs.recordBaseline(bundle, ctx.userId, res.revision)
      cbs.touchSynced()
      await cbs.pruneVaultExcept(upload.credentialRef)
      cbs.onStatusChange('idle')
      cbs.onSuccess({ revision: res.revision, checksum: res.checksum } as SyncMeta)
    } else if (res.conflict) {
      // Another device pushed since our expectedRevision → conflict → merge
      const meta = await pullMeta(ctx.client, ctx.userId)
      if (meta) await cbs.openMergeSheet(meta)
    } else {
      cbs.onError(res.error || 'Failed to push snapshot')
    }
  } catch (e) {
    cbs.onError(e instanceof Error ? e : String(e))
  }
}

/**
 * Prompt: Open the merge sheet for user to resolve a genuine conflict.
 * Called when: Both local and cloud changed since last-synced baseline.
 * Downloads cloud, classifies domains, shows UI for per-domain/per-item choices.
 */
export async function executePrompt(
  ctx: ExecuteOpContext,
  cbs: ExecuteOpCallbacks,
  meta: SyncMeta
): Promise<void> {
  cbs.onStatusChange('syncing')
  try {
    cbs.setMergeOpen(true)
    await cbs.openMergeSheet(meta)
  } catch (e) {
    cbs.onError(e instanceof Error ? e : String(e))
    cbs.onStatusChange('idle')
  }
}

// ---- Helpers ----

/**
 * Build a snapshot with secrets policy applied.
 * Reused by pull/push to avoid redundant exports.
 */
async function buildSnapshot(includeSecrets: boolean): Promise<BackupBundle> {
  const { exportBundle } = await import('../backup')
  return exportBundle({ includeSecrets })
}

/**
 * Pull sync metadata (revision, checksum, path) from the server.
 * Null if user never synced.
 */
export async function pullMeta(client: SupabaseClient, userId: string): Promise<SyncMeta | null> {
  const { data, error } = await client
    .from('user_sync')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) {
    console.warn('[nexow] could not read sync metadata', error)
    return null
  }
  return (data as SyncMeta | null) ?? null
}
