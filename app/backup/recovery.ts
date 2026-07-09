// Local "undo" store for reversible cloud adopts.
//
// Adopting the cloud (the merge sheet → "Take everything from cloud", a merge apply, or
// any pull) REPLACES the single local store — destructive if the cloud copy turns out
// empty/wrong. Before
// that import, useSync stashes the device's full pre-pull bundle HERE so the user can
// restore it in one click. This lives in its OWN IndexedDB (`nexow-recovery`) so
// importBundle's clear-all — which only touches the widgets/connectors/settings DBs
// and owned localStorage — never erases the safety copy.
//
// Only the most recent snapshot is kept (single key): one level of undo for "the last
// thing that replaced my data".

import { openDB, type IDBPDatabase } from 'idb'
import type { BackupBundle } from '~/backup'
import { sealSecret, openSecret, type SealedValue } from '~/utils/security/deviceVault'

const DB_NAME = 'nexow-recovery'
const DB_VERSION = 1
const STORE = 'snapshots'
const KEY = 'last'

export interface RecoverySnapshot {
  /** When the snapshot was taken (unix ms). */
  savedAt: number
  /** The pre-pull local bundle with credentials REMOVED — those are sealed separately
   *  in `credentialsSealed`, so the recovery DB holds no plaintext keys. */
  bundle: BackupBundle
  /** Device-key-sealed JSON of `{connections, secrets}`, or absent when the snapshot
   *  had no credentials. Sealed with the non-extractable per-device key (deviceVault),
   *  mirroring how settingsDb/connectionDb protect secrets at rest — so a browser
   *  profile copy of this DB yields ciphertext, not keys. */
  credentialsSealed?: SealedValue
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

/** Stash the current device bundle as the restorable pre-pull snapshot, with its
 *  credentials sealed under the device key (never plaintext at rest). Best-effort: a
 *  failed save must never block the sync it's protecting. Returns the stored (sealed)
 *  snapshot so the caller can surface it without re-reading. The bundle must be a plain
 *  object (exportBundle output) — a Vue reactive proxy would fail structured-clone. */
export async function saveRecoverySnapshot(bundle: BackupBundle): Promise<RecoverySnapshot | null> {
  try {
    const hasCreds = (bundle.connections?.length ?? 0) > 0 || (bundle.secrets?.length ?? 0) > 0
    const credentialsSealed = hasCreds
      ? await sealSecret(JSON.stringify({ connections: bundle.connections ?? [], secrets: bundle.secrets ?? [] }))
      : undefined
    const snap: RecoverySnapshot = {
      savedAt: Date.now(),
      // Strip plaintext credentials from what lands in the (unencrypted) recovery DB.
      bundle: { ...bundle, connections: [], secrets: [] },
      credentialsSealed
    }
    await (await db()).put(STORE, snap, KEY)
    return snap
  } catch (e) {
    console.warn('[nexow] could not save recovery snapshot', e)
    return null
  }
}

/**
 * Reconstitute the full pre-pull bundle (credentials decrypted) for a restore. On a
 * decrypt failure — a rotated/lost device key, or a snapshot from another device —
 * returns the bundle with `includesSecrets:false` so importBundle won't clear the
 * device's CURRENT credentials against empty arrays; everything else still restores.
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

/** The most recent pre-pull snapshot, or null. */
export async function getRecoverySnapshot(): Promise<RecoverySnapshot | null> {
  try {
    return (await (await db()).get(STORE, KEY)) ?? null
  } catch {
    return null
  }
}

/** Forget the recovery snapshot (after a restore, or an explicit dismiss). */
export async function clearRecoverySnapshot(): Promise<void> {
  try {
    await (await db()).delete(STORE, KEY)
  } catch {
    /* ignore */
  }
}
