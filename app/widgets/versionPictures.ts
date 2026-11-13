// A picture of EVERY version this device has seen running — a device-local cache beside the
// hosted per-version pictures (~/widgets/versionThumbs).
//
// The hosted picture only exists for a version that ran while its author was signed in to the
// cloud (privacy mode never uploads), so most versions in the rail had none to show. This keeps
// the shot the capture pipeline takes anyway, keyed by the version's commit id, in IndexedDB on
// this device: it works in every storage mode, costs no upload, and never replicates — a
// thumbnail per version in user_docs would grow every account's sync volume for a cache.
//
// Keyed by COMMIT id, not by widget: a commit id is content-derived (~/widgets/commitId), so the
// same version installed twice, forked or opened from the registry shows the same picture.
// Bounded (LRU on savedAt): a cache, never content — a device wipe drops it with the rest of the
// account's local leftovers (~/backup wipe list).

import { openDB, type IDBPDatabase } from 'idb'
import { isCommitId } from '~/widgets/commitId'

export const VERSION_PICTURES_DB_NAME = 'nexow-version-pictures'
const DB_VERSION = 1
const STORE = 'pictures'
/** Pictures kept on this device. A JPEG thumbnail is ~10–40 KB, so this is a few MB at most. */
export const MAX_VERSION_PICTURES = 300

export interface StoredVersionPicture {
  commitId: string
  dataUrl: string
  savedAt: number
}

let dbPromise: Promise<IDBPDatabase> | null = null
function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(VERSION_PICTURES_DB_NAME, DB_VERSION, {
      upgrade(d) {
        if (!d.objectStoreNames.contains(STORE)) {
          const store = d.createObjectStore(STORE, { keyPath: 'commitId' })
          store.createIndex('savedAt', 'savedAt')
        }
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

function available(): boolean {
  return typeof indexedDB !== 'undefined'
}

/** Only a real picture: a data URL of an image, never an arbitrary string. */
export function isPictureDataUrl(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(value)
}

/** The stored picture of `commitId`, or null. Never throws. */
export async function readVersionPicture(commitId: string | null | undefined): Promise<string | null> {
  if (!available() || !isCommitId(commitId)) return null
  try {
    const row = (await (await db()).get(STORE, commitId)) as StoredVersionPicture | undefined
    return row && isPictureDataUrl(row.dataUrl) ? row.dataUrl : null
  } catch {
    return null
  }
}

/** The ids, oldest first, to drop so that `count` rows fit under `max`. Pure. */
export function picturesToEvict(rows: ReadonlyArray<{ commitId: string; savedAt: number }>, max = MAX_VERSION_PICTURES): string[] {
  if (rows.length <= max) return []
  return [...rows]
    .sort((a, b) => a.savedAt - b.savedAt)
    .slice(0, rows.length - max)
    .map((r) => r.commitId)
}

/** Keep `dataUrl` as the picture of `commitId`, replacing any earlier one. Never throws. */
export async function writeVersionPicture(commitId: string | null | undefined, dataUrl: string): Promise<boolean> {
  if (!available() || !isCommitId(commitId) || !isPictureDataUrl(dataUrl)) return false
  try {
    const d = await db()
    await d.put(STORE, { commitId, dataUrl, savedAt: Date.now() } satisfies StoredVersionPicture)
    const keys = (await d.getAllFromIndex(STORE, 'savedAt')) as StoredVersionPicture[]
    for (const id of picturesToEvict(keys)) await d.delete(STORE, id)
    return true
  } catch {
    return false
  }
}
