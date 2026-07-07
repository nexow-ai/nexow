// Pure decision core for cloud-sync reconcile (see useSync.ts `reconcile`).
//
// Extracted from the side-effecting orchestrator so the branch logic — which is
// exactly where an infinite pull/reload loop once hid — can be unit-tested
// without a Supabase / IndexedDB / window harness. Given a device's local state
// and the server metadata, this decides the single next action; useSync performs
// the actual I/O (push, import+reload, prompt, …).

import type { SyncMeta } from './index'

export type ReconcileAction =
  | 'idle' // already in sync, or nothing worth syncing
  | 'establish' // cloud empty + local has content → seed it (push from revision 0)
  | 'adopt' // identical content on both sides → just record the server revision
  | 'pull' // take the cloud snapshot (applyPull → import + reload)
  | 'prompt' // divergent first-link → ask the user which side wins
  | 'push' // local is newer → overwrite the cloud

export interface ReconcileInput {
  /** Does the current local snapshot hold real user data (widgets/library/groups/
   *  connections)? The STRICT anti-wipe signal — drives the adopt/pull/prompt/push
   *  branches so a fresh device still silently adopts a populated cloud. */
  localHasContent: boolean
  /** Does local hold anything worth SEEDING — including settings-only state that
   *  `localHasContent` ignores (appearance, language, panel/layout prefs)? Used ONLY
   *  for the empty-cloud establish gate, so a user who customized settings but hasn't
   *  made a widget still seeds the cloud (and thus syncs those settings). */
  localHasSyncableState: boolean
  /** Content checksum of the current local snapshot. */
  localChecksum: string
  /** Revision this device last adopted (0 if never synced here). */
  localRevision: number
  /** Server sync metadata, or null if the user has never synced. */
  meta: SyncMeta | null
}

/**
 * Decide the next reconcile action from local vs. server state. Pure: no I/O, no
 * globals — every input is a primitive or the plain `meta` row.
 *
 * When this returns 'adopt' | 'pull' | 'prompt', `meta` is guaranteed non-null
 * (those branches only fire after the empty-cloud guard), so the caller may assert it.
 */
export function decideReconcile({
  localHasContent,
  localHasSyncableState,
  localChecksum,
  localRevision,
  meta
}: ReconcileInput): ReconcileAction {
  // Cloud is empty (or never established) → seed from this device, but only if we
  // actually have something. Never seed the cloud with a truly empty snapshot. Uses
  // the BROADER signal so settings-only customizations (theme/language/layout, no
  // widget yet) still seed and thus sync; the server CAS makes establishing safe.
  if (!meta || meta.revision === 0 || !meta.storage_path) {
    return localHasSyncableState ? 'establish' : 'idle'
  }
  // Identical content already — adopt the server revision without touching data.
  if (meta.checksum && meta.checksum === localChecksum) return 'adopt'
  // Local is empty — cleared storage, a fresh device, or an error state. NEVER push
  // this empty state up (the cloud-poisoning wipe). RESTORE from the cloud instead,
  // but ONLY when the cloud moved AHEAD of the revision we already adopted.
  //
  // The `> localRevision` guard (NOT `> 0`) is load-bearing: applyPull adopts the
  // pulled revision then reloads, and reconcile re-runs on every boot (the auth
  // plugin calls onSignIn for each restored session). If the pulled snapshot is
  // itself content-empty per bundleHasContent (e.g. dashboards/appearance but no
  // widgets, or connections with sync-secrets off), localHasContent stays false
  // after the import — so an unguarded `> 0` would re-pull → reload → forever (the
  // claim-username reload loop). This bounds it to one restore per new revision.
  if (!localHasContent) {
    return meta.revision > localRevision ? 'pull' : 'idle'
  }
  // Local has its own data but has never synced on this device → let the user pick.
  if (localRevision === 0) return 'prompt'
  // Both sides have content and diverge → last-writer-by-revision wins.
  return meta.revision > localRevision ? 'pull' : 'push'
}
