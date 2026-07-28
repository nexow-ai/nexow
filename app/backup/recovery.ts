// Local "undo" store for anything that REPLACES this device's data.
//
// Adopting the cloud (a pull, a merge apply, "take everything from cloud"), switching
// accounts away from signed-out work, or restoring a backup file all clean-replace the single
// local store — destructive if the incoming copy turns out to be empty or wrong. Before any
// of those, the caller stashes the device's full pre-import bundle HERE so it can be restored
// in one click.
//
// This lives in its OWN IndexedDB (`nexow-recovery`) so importBundle's clear-all — which only
// touches the widgets/connections/settings DBs and owned localStorage — never erases the
// safety copy.
//
// A BOUNDED HISTORY, not one slot. It used to keep only the newest snapshot under a fixed
// key, which meant the safety copy protecting one action was silently destroyed by the next:
// stash your signed-out work during an account switch, let a routine cloud pull happen, and
// the undo for that work was gone. Each destructive action now appends its own snapshot and
// we keep the last MAX_SNAPSHOTS, so an undo can't be clobbered by unrelated activity.

import { openDB, type IDBPDatabase } from 'idb'
import type { BackupBundle } from '~/backup'
import { sealSecret, openSecret, isSealed, resealToActive, type SealedValue } from '~/utils/security/deviceVault'

const DB_NAME = 'nexow-recovery'
const DB_VERSION = 1
const STORE = 'snapshots'
/** The pre-history single-slot key. Migrated into the history on first read. */
const LEGACY_KEY = 'last'
/** How many snapshots to retain. Each is a full bundle, so this is a real disk cost —
 *  enough for "undo the last few destructive things", not an archive. */
const MAX_SNAPSHOTS = 10

/** What replaced the data — so the restore list says *why* each snapshot exists. */
export type RecoveryReason =
  | 'pull' // adopted the cloud snapshot
  | 'merge' // applied a merge resolution
  | 'revert' // discarded local edits for the cloud copy
  | 'switch' // switched accounts away from signed-out work
  | 'import' // restored a backup file

/** Counts of what a snapshot would give back, so the UI needn't open the bundle. */
export interface RecoverySummary {
  widgets: number
  library: number
  groups: number
  connections: number
}

export interface RecoverySnapshot {
  /** Stable key within the store. */
  id: string
  /** When the snapshot was taken (unix ms). */
  savedAt: number
  /** What was about to replace the data. */
  reason: RecoveryReason
  /** What's in it, for the restore list. */
  summary: RecoverySummary
  /** The pre-import local bundle with credentials REMOVED — those are sealed separately in
   *  `credentialsSealed`, so the recovery DB holds no plaintext keys. */
  bundle: BackupBundle
  /** Device-key-sealed JSON of `{connections, secrets}`, or absent when the snapshot had no
   *  credentials. Sealed with the non-extractable per-device key (deviceVault), mirroring how
   *  settingsDb/connectionDb protect secrets at rest — so a browser profile copy of this DB
   *  yields ciphertext, not keys. */
  credentialsSealed?: SealedValue
}

/**
 * Strictly increasing "when saved" stamp. `Date.now()` only has millisecond resolution, so two
 * snapshots stashed in the same tick — e.g. an account switch immediately followed by a pull —
 * would share a `savedAt`. The list is ordered by `savedAt` and everything downstream
 * (getRecoverySnapshot, restore, prune) trusts "newest first"; on a tie IndexedDB's key-order
 * `getAll` would let the random id suffix decide the winner, making it non-deterministic. Bump
 * past the last stamp on a collision so order always follows save order within a session.
 */
let lastSavedAt = 0
function nextSavedAt(): number {
  const now = Date.now()
  lastSavedAt = now > lastSavedAt ? now : lastSavedAt + 1
  return lastSavedAt
}

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!import.meta.client) return Promise.reject(new Error('recoveryDb is client-only'))
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE)
      },
      // Mirror the other DB modules: don't deadlock a future upgrade, don't cache a
      // dead/failed handle.
      blocking() {
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        dbPromise = null
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

export function summarize(bundle: BackupBundle): RecoverySummary {
  return {
    widgets: bundle.widgets?.widgets?.length ?? 0,
    library: bundle.widgets?.library?.length ?? 0,
    groups: bundle.widgets?.groups?.length ?? 0,
    connections: bundle.connections?.length ?? 0
  }
}

/**
 * Stash the current device bundle as a restorable pre-import snapshot, with its credentials
 * sealed under the device key (never plaintext at rest).
 *
 * Returns null on failure (quota, a dead DB). **The caller MUST treat null as fatal and
 * abandon the destructive action** — this used to be documented as "best-effort: a failed
 * save must never block the sync it's protecting", which had it exactly backwards: it meant a
 * device with a full quota would sail past the failed safety copy and destroy the data anyway.
 *
 * The bundle must be a plain object (exportBundle output) — a Vue reactive proxy would fail
 * structured-clone.
 */
export async function saveRecoverySnapshot(
  bundle: BackupBundle,
  reason: RecoveryReason = 'pull'
): Promise<RecoverySnapshot | null> {
  try {
    const hasCreds = (bundle.connections?.length ?? 0) > 0 || (bundle.secrets?.length ?? 0) > 0
    const credentialsSealed = hasCreds
      ? await sealSecret(JSON.stringify({ connections: bundle.connections ?? [], secrets: bundle.secrets ?? [] }))
      : undefined
    const savedAt = nextSavedAt()
    const snap: RecoverySnapshot = {
      id: `${savedAt}-${Math.random().toString(36).slice(2, 8)}`,
      savedAt,
      reason,
      summary: summarize(bundle),
      // Strip plaintext credentials from what lands in the (unencrypted) recovery DB.
      bundle: { ...bundle, connections: [], secrets: [] },
      credentialsSealed
    }
    await (await db()).put(STORE, snap, snap.id)
    await prune()
    return snap
  } catch (e) {
    console.warn('[nexow] could not save recovery snapshot', e)
    return null
  }
}

/** Drop the oldest snapshots beyond MAX_SNAPSHOTS. Best-effort — a failed prune only costs
 *  disk, it never costs data. */
async function prune(): Promise<void> {
  try {
    const all = await listRecoverySnapshots()
    const d = await db()
    for (const snap of all.slice(MAX_SNAPSHOTS)) {
      await d.delete(STORE, snap.id)
    }
  } catch {
    /* ignore */
  }
}

/**
 * Every stored snapshot, newest first.
 *
 * Also migrates the pre-history single-slot entry (`last`) into the history, so an undo saved
 * by an older build survives the upgrade rather than being orphaned.
 */
export async function listRecoverySnapshots(): Promise<RecoverySnapshot[]> {
  try {
    const d = await db()
    const legacy = (await d.get(STORE, LEGACY_KEY)) as Partial<RecoverySnapshot> | undefined
    if (legacy?.bundle) {
      const savedAt = legacy.savedAt ?? Date.now()
      const migrated: RecoverySnapshot = {
        id: `${savedAt}-legacy`,
        savedAt,
        reason: legacy.reason ?? 'pull',
        summary: legacy.summary ?? summarize(legacy.bundle),
        bundle: legacy.bundle,
        credentialsSealed: legacy.credentialsSealed
      }
      await d.put(STORE, migrated, migrated.id)
      await d.delete(STORE, LEGACY_KEY)
    }
    const all = ((await d.getAll(STORE)) ?? []) as RecoverySnapshot[]
    // Newest first. `savedAt` decides; on the rare cross-session same-ms tie fall back to the
    // id so the order is at least deterministic rather than dependent on getAll's key order.
    return all.filter((s) => s?.id && s?.bundle).sort((a, b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id))
  } catch {
    return []
  }
}

/**
 * Reconstitute a snapshot's full bundle (credentials decrypted) for a restore. On a decrypt
 * failure — a rotated/lost device key, or a snapshot from another device — returns the bundle
 * with `includesSecrets:false` so importBundle won't clear the device's CURRENT credentials
 * against empty arrays; everything else still restores.
 */
export async function openRecoveryBundle(snap: RecoverySnapshot): Promise<BackupBundle> {
  if (!snap.credentialsSealed) return snap.bundle
  try {
    const parsed = JSON.parse(await openSecret(snap.credentialsSealed)) as {
      connections?: BackupBundle['connections']
      secrets?: BackupBundle['secrets']
    }
    return { ...snap.bundle, connections: parsed.connections ?? [], secrets: parsed.secrets ?? [] }
  } catch (e) {
    console.warn('[nexow] could not decrypt recovery credentials — restoring without them', e)
    return { ...snap.bundle, includesSecrets: false, connections: [], secrets: [] }
  }
}

/** App-lock key rotation: re-seal every snapshot's credentials blob under the
 *  ACTIVE device key (see utils/security/appLock). Row-level failures are
 *  tolerated — openRecoveryBundle already restores without credentials when the
 *  blob is unopenable — but a dead DB throws so the rotation keeps the retired
 *  key instead of orphaning this store. */
export async function resealRecoveryCredentialsAtRest(): Promise<void> {
  const d = await db()
  for (const snap of ((await d.getAll(STORE)) ?? []) as RecoverySnapshot[]) {
    try {
      if (!snap?.id || !isSealed(snap.credentialsSealed)) continue
      const next = await resealToActive(snap.credentialsSealed)
      if (next && next !== snap.credentialsSealed) await d.put(STORE, { ...snap, credentialsSealed: next }, snap.id)
    } catch (err) {
      console.warn('[nexow] could not re-seal recovery credentials', snap?.id, err)
    }
  }
}

/** The most recent snapshot, or null. */
export async function getRecoverySnapshot(): Promise<RecoverySnapshot | null> {
  return (await listRecoverySnapshots())[0] ?? null
}

/** Forget one snapshot by id, or ALL of them when called with no id. */
export async function clearRecoverySnapshot(id?: string): Promise<void> {
  try {
    const d = await db()
    if (id) {
      await d.delete(STORE, id)
      return
    }
    for (const snap of await listRecoverySnapshots()) await d.delete(STORE, snap.id)
    await d.delete(STORE, LEGACY_KEY)
  } catch {
    /* ignore */
  }
}
