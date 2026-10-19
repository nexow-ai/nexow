// The camera widget's photos and videos, on this device.
//
// This database is the gallery's local copy, not the account's. A signed-in
// cloud account also stores each clip in the private `camera-roll` bucket
// (see cameraRollCloud.ts). Privacy mode and a signed-out browser keep only
// this copy. It lives outside the widget store that backups enumerate: a
// picture of the user's face is not a widget. A device wipe deletes this
// database by name (see wipeLocalData); the account copy leaves with the
// account (account_storage_objects).
//
// Bounded, because a video is large and IndexedDB quota failures surface as a
// silent missing gallery. Oldest goes first. One clip bigger than the single-item
// ceiling is refused rather than evicting the whole roll to make room for a file
// the review overlay can already save.
import { openDB, type IDBPDatabase } from 'idb'

export const CAMERA_ROLL_DB_NAME = 'nexow-camera-roll'
const DB_VERSION = 1
const STORE = 'clips'

/** How long a camera-only clip runs before we stop and keep it. */
export const CAMERA_CLIP_MAX_MS = 3 * 60 * 1000

export const CAMERA_ROLL_MAX_ITEMS = 40
export const CAMERA_ROLL_MAX_BYTES = 80 * 1024 * 1024
/** One clip. A screen recording past this stays in the recorder's review. */
export const CAMERA_ROLL_ITEM_MAX_BYTES = 48 * 1024 * 1024

export interface CameraRollLimits {
  maxItems: number
  maxBytes: number
  itemMax: number
}

export const DEFAULT_CAMERA_ROLL_LIMITS: CameraRollLimits = {
  maxItems: CAMERA_ROLL_MAX_ITEMS,
  maxBytes: CAMERA_ROLL_MAX_BYTES,
  itemMax: CAMERA_ROLL_ITEM_MAX_BYTES
}

export type CameraRollKind = 'photo' | 'video'
/** Where the pixels came from. `window` is the whole app; `canvas` is the screen. */
export type CameraRollSource = 'camera' | 'canvas' | 'window'

export interface CameraRollRecord {
  id: string
  kind: CameraRollKind
  source: CameraRollSource
  filterId: string
  mime: string
  blob: Blob
  poster: Blob | null
  width: number
  height: number
  durationMs: number
  bytes: number
  createdAt: number
  /** Path in the `camera-roll` bucket, once the account copy exists. */
  storagePath: string | null
}

/** What IndexedDB actually holds. Blobs don't survive every structured-clone
 *  implementation the same way; the bytes do, and the Blob is rebuilt on read. */
interface StoredClip {
  id: string
  kind: CameraRollKind
  source: CameraRollSource
  filterId: string
  mime: string
  data: ArrayBuffer
  posterData: ArrayBuffer | null
  width: number
  height: number
  durationMs: number
  bytes: number
  createdAt: number
  storagePath?: string | null
}

export interface CameraRollPutResult {
  outcome: CameraRollWrite
  record: CameraRollRecord | null
}

export interface NewCameraRollItem {
  kind: CameraRollKind
  source: CameraRollSource
  filterId: string
  mime: string
  blob: Blob
  poster: Blob | null
  width: number
  height: number
  durationMs: number
  createdAt?: number
}

export type CameraRollWrite = 'saved' | 'too-large' | 'unavailable'

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(CAMERA_ROLL_DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          store.createIndex('createdAt', 'createdAt')
        }
      },
      blocking() {
        void dbPromise?.then((database) => database.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        dbPromise = null
      }
    })
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

/**
 * Ids to delete, oldest first, so that adding `incomingBytes` lands inside both
 * caps. The incoming clip itself is never in the list — a clip that cannot fit
 * even in an empty roll is the caller's `'too-large'`, not an eviction.
 */
export function cameraRollDropIds(
  existing: { id: string; createdAt: number; bytes: number }[],
  incomingBytes: number,
  limits: Pick<CameraRollLimits, 'maxItems' | 'maxBytes'> = DEFAULT_CAMERA_ROLL_LIMITS
): string[] {
  const ordered = [...existing].sort((a, b) => a.createdAt - b.createdAt)
  const drop: string[] = []
  let count = ordered.length + 1
  let bytes = ordered.reduce((sum, row) => sum + row.bytes, 0) + incomingBytes
  for (const row of ordered) {
    if (count <= limits.maxItems && bytes <= limits.maxBytes) break
    drop.push(row.id)
    count -= 1
    bytes -= row.bytes
  }
  return drop
}

function toRecord(stored: StoredClip): CameraRollRecord {
  return {
    id: stored.id,
    kind: stored.kind,
    source: stored.source,
    filterId: stored.filterId,
    mime: stored.mime,
    blob: new Blob([stored.data], { type: stored.mime }),
    poster: stored.posterData ? new Blob([stored.posterData], { type: 'image/jpeg' }) : null,
    width: stored.width,
    height: stored.height,
    durationMs: stored.durationMs,
    bytes: stored.bytes,
    createdAt: stored.createdAt,
    storagePath: stored.storagePath ?? null
  }
}

export async function listCameraRoll(): Promise<CameraRollRecord[]> {
  if (!import.meta.client || typeof indexedDB === 'undefined') return []
  try {
    const rows = await (await db()).getAll(STORE) as StoredClip[]
    return rows
      .filter((row) => row?.data instanceof ArrayBuffer)
      .map(toRecord)
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

export async function putCameraRoll(
  item: NewCameraRollItem,
  limits: CameraRollLimits = DEFAULT_CAMERA_ROLL_LIMITS
): Promise<CameraRollPutResult> {
  if (!import.meta.client || typeof indexedDB === 'undefined') return { outcome: 'unavailable', record: null }
  const bytes = item.blob.size + (item.poster?.size ?? 0)
  if (bytes <= 0 || bytes > limits.itemMax || bytes > limits.maxBytes) return { outcome: 'too-large', record: null }
  try {
    // Read the bytes before opening the transaction. Awaiting a Blob here
    // would let the transaction auto-commit before the put.
    const data = await item.blob.arrayBuffer()
    const posterData = item.poster ? await item.poster.arrayBuffer() : null
    const database = await db()
    const existing = await database.getAll(STORE) as StoredClip[]
    const drop = cameraRollDropIds(existing, bytes, limits)
    const tx = database.transaction(STORE, 'readwrite')
    for (const id of drop) await tx.store.delete(id)
    const record: StoredClip = {
      id: crypto.randomUUID(),
      kind: item.kind,
      source: item.source,
      filterId: item.filterId,
      mime: item.mime,
      data,
      posterData,
      width: item.width,
      height: item.height,
      durationMs: item.durationMs,
      bytes,
      createdAt: item.createdAt ?? Date.now()
    }
    await tx.store.put(record)
    await tx.done
    return { outcome: 'saved', record: toRecord(record) }
  } catch {
    return { outcome: 'unavailable', record: null }
  }
}

export async function getCameraRoll(id: string): Promise<CameraRollRecord | null> {
  if (!import.meta.client || typeof indexedDB === 'undefined') return null
  try {
    const row = await (await db()).get(STORE, id) as StoredClip | undefined
    if (!row?.data) return null
    return toRecord(row)
  } catch {
    return null
  }
}

/** Remember where the account copy lives, so a later delete can remove it. */
export async function setCameraRollStoragePath(id: string, storagePath: string): Promise<void> {
  if (!import.meta.client || typeof indexedDB === 'undefined') return
  try {
    const database = await db()
    const row = await database.get(STORE, id) as StoredClip | undefined
    if (!row) return
    row.storagePath = storagePath
    await database.put(STORE, row)
  } catch {
    /* the account copy can still be removed by id */
  }
}

export async function deleteCameraRoll(id: string): Promise<void> {
  if (!import.meta.client || typeof indexedDB === 'undefined') return
  try {
    await (await db()).delete(STORE, id)
  } catch {
    /* best-effort — the gallery refreshes from whatever is still there */
  }
}

/** Test hook: drop the cached handle so a fresh fake IndexedDB is picked up. */
export function __resetCameraRollDb(): void {
  void dbPromise?.then((database) => database.close()).catch(() => {})
  dbPromise = null
}
