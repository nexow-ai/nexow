// Sync state machine: pure decision router for the three scenarios.
//
// Converts local state + cloud metadata into a clear SyncOperation that
// the orchestrator (useSync) executes. No side effects, no I/O, testable
// in pure node environment. Extracted from decideReconcile to handle the
// new "establish" scenario (new user + empty cloud).

import type { BackupBundle } from '../backup'
import type { SyncMeta } from './index'

export type SyncOperation =
  | { type: 'idle' }
  | { type: 'establish'; bundle: BackupBundle; checksum: string }
  | { type: 'adopt'; meta: SyncMeta; bundle: BackupBundle }
  | { type: 'pull'; meta: SyncMeta; force?: boolean }
  | { type: 'push'; bundle: BackupBundle; checksum: string; expectedRev: number }
  | { type: 'prompt'; meta: SyncMeta }

export interface SyncMachineInput {
  /** The local snapshot being evaluated. */
  bundle: BackupBundle
  /** Does local hold real user data (widgets/connections)? Strict anti-wipe signal. */
  localHasContent: boolean
  /** Does local hold anything worth seeding (content OR settings)? */
  localHasSyncableState: boolean
  /** Checksum of local snapshot. */
  localChecksum: string
  /** Checksum of last snapshot this device synced (null if never synced or cross-account). */
  baselineChecksum: string | null
  /** Revision this device last adopted (0 if never synced or cross-account). */
  localRevision: number
  /** Server metadata, or null if user never synced. */
  meta: SyncMeta | null
}

/**
 * Route local vs cloud state to the next sync action. Pure: no I/O, no globals.
 * Returns a SyncOperation describing WHAT to do; the caller executes it.
 *
 * Three Scenarios:
 *
 * 1. New User + Empty Cloud
 *    Cloud is null/revision=0, local has content → 'establish'
 *    Action: Push local snapshot to seed the cloud (unless user dismisses via modal)
 *
 * 2. User Has Cloud + Untracked Local Changes
 *    Cloud exists, checksums differ → classify via baseline
 *    - Only cloud moved (fast-forward) → 'pull'
 *    - Only local moved (fast-forward) → 'push'
 *    - Both moved (genuine conflict) → 'prompt' (merge sheet)
 *
 * 3. Empty Local → Pull Cloud
 *    Local is empty, cloud ahead → 'pull'
 *    Action: Download, import, reload (loop-guarded, empty-remote-guarded)
 */
export async function decideSyncOperation(input: SyncMachineInput): Promise<SyncOperation> {
  const { bundle, localHasContent, localHasSyncableState, localChecksum, baselineChecksum, localRevision, meta } = input

  // Scenario 1: New user, empty cloud, local has something.
  // Don't auto-establish — let EstablishSyncModal ask user whether to push local or discard.
  if (!meta || meta.revision === 0 || !meta.storage_path) {
    if (localHasSyncableState) {
      return { type: 'establish', bundle, checksum: localChecksum }
    }
    return { type: 'idle' }
  }

  // Scenario 3a: Local is empty, cloud holds data, cloud is ahead.
  // Fast-forward pull: adopt the cloud snapshot (loop-guarded by applyPull).
  if (!localHasContent) {
    return meta.revision > localRevision ? { type: 'pull', meta } : { type: 'idle' }
  }

  // Scenario 2 + 3b: Local has content, cloud has content, checksums differ.
  // Derive which side moved since the last-synced baseline to detect fast-forwards.
  const haveBaseline = baselineChecksum != null && localRevision > 0
  if (!haveBaseline) {
    // Genuine first link on this device/account with its own data: no common ancestor.
    // Can't safely fast-forward either way → let user choose via merge sheet.
    return { type: 'prompt', meta }
  }

  // We have a common ancestor — classify the divergence:
  const localChanged = localChecksum !== baselineChecksum
  const cloudChanged = meta.revision > localRevision

  // Both moved since baseline → genuine conflict (merge sheet)
  if (localChanged && cloudChanged) {
    return { type: 'prompt', meta }
  }

  // Only cloud moved → fast-forward pull
  if (cloudChanged) {
    return { type: 'pull', meta }
  }

  // Only local moved → fast-forward push
  if (localChanged) {
    return { type: 'push', bundle, checksum: localChecksum, expectedRev: localRevision }
  }

  // Neither moved (shouldn't happen, adopt handles identical checksums) → idle
  return { type: 'idle' }
}

/**
 * Variant: when Scenario 1 is dismissed (user chose "discard local"), adopt the
 * empty cloud as a fast-forward without pushing.
 */
export async function adoptEstablish(meta: SyncMeta, bundle: BackupBundle): Promise<SyncOperation> {
  return { type: 'adopt', meta, bundle }
}
