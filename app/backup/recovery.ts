// Local "undo" store for reversible cloud adopts.
//
// Adopting the cloud (SyncReconcileModal → "Use the cloud", or any pull) REPLACES the
// single local store — destructive if the cloud copy turns out empty/wrong. Before
// that import, useSync stashes the device's full pre-pull bundle HERE so the user can
// restore it in one click. This lives in its OWN IndexedDB (`nexow-recovery`) so
// importBundle's clear-all — which only touches the widgets/connectors/settings DBs
// and owned localStorage — never erases the safety copy.
//
// Only the most recent snapshot is kept (single key): one level of undo for "the last
// thing that replaced my data".

import { openDB, type IDBPDatabase } from 'idb'
import type { BackupBundle } from '~/backup'

const DB_NAME = 'nexow-recovery'
const DB_VERSION = 1
const STORE = 'snapshots'
const KEY = 'last'

export interface RecoverySnapshot {
  /** When the snapshot was taken (unix ms). */
  savedAt: number
  /** The full pre-pull local bundle (includes secrets — it never leaves the device). */
  bundle: BackupBundle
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

/** Stash the current device bundle as the restorable pre-pull snapshot. Best-effort:
 *  a failed save must never block the sync it's protecting. The bundle must be a plain
 *  object (exportBundle output) — a Vue reactive proxy would fail structured-clone. */
export async function saveRecoverySnapshot(bundle: BackupBundle): Promise<void> {
  try {
    const snap: RecoverySnapshot = { savedAt: Date.now(), bundle }
    await (await db()).put(STORE, snap, KEY)
  } catch (e) {
    console.warn('[nexow] could not save recovery snapshot', e)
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
