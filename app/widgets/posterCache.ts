// THE BOOT POSTER CACHE — this device's warm copy of the widget previews.
//
// A widget box is blank from the moment the canvas mounts until its sandbox has
// parsed a document, imported a module graph and run render(). The poster fills that
// gap with the widget's own last rendered still, so a canvas comes up looking like
// itself instead of like a grid of empty rectangles.
//
// WHY THIS FILE EXISTS AT ALL. The previews are already stored — but in cloud mode
// they live only in the in-memory doc cache (~/sync/cache), and 'thumbnail' is the
// first entry in DEFERRED_HYDRATION_COLLECTIONS: it is pulled DETACHED, after
// setBootState('ready'), batched behind widget-version and widget-chat ("megabytes of
// source"). So during exactly the window a poster exists to cover, the account's
// previews are still on the network. Reading them from the device is the only way to
// have a picture in every box on the first frame.
//
// A CACHE, NEVER A RECORD. Every row here is a copy of something the account already
// owns; losing the lot costs one boot's posters and nothing else. So:
//   * it lives in its OWN database, not in `nexow-widgets`. That store is the real
//     thing in privacy mode and is enumerated by exportWidgetDb/ALL_STORES — mixing
//     an evictable view cache into the store that backs backups and privacy-mode
//     moves would make one store mean two different things depending on the mode.
//   * every operation is best-effort. A blocked upgrade, a private window with no
//     IndexedDB, a quota rejection: all degrade to "no posters this boot", never to
//     an error the user sees.
//   * it is bounded and evicted oldest-first, because previews are base64 JPEGs and
//     an account's preview set (widgets AND library entries) has no ceiling.
//
// Rows are SCOPED BY ACCOUNT. Ids alone would nearly do — a widget id is a uuid, so
// one account can never ask for another's — but "nearly" is not the contract. "Remove
// this account from this device" has to be able to take the pictures with it, and a
// switch has to be able to stop holding the outgoing account's stills in memory;
// neither is expressible without knowing whose a row is. So each row carries the uid
// that wrote it, reads are filtered by it, and there is a per-uid clear.
//
// The whole database is also dropped by "sign out & remove from this device"
// (wipeLocalData deletes it by name) — pictures of the account's dashboards are
// exactly what that action is about.
import { openDB, type IDBPDatabase } from 'idb'

export const POSTER_DB_NAME = 'nexow-posters'
const DB_VERSION = 1
const STORE = 'posters'

/**
 * Rows kept on the device, across all accounts on this browser.
 *
 * This is really a BOOT BUDGET, not a storage one. The read runs before the app is
 * declared ready and its deserialize is main-thread work no timeout can preempt, so
 * the cap is what bounds it. Measured in Chrome against real previews: 96 rows is
 * ~1.9MB and ~45ms, 240 rows is ~4.8MB and ~160ms, roughly linear. 120 keeps the
 * worst case around a frame or two while still covering far more widgets than any
 * canvas has — and the set is topped up from the account's own previews every boot,
 * so an evicted row comes back the moment it is looked at again.
 */
export const POSTER_CACHE_MAX = 120

export interface PosterRow {
  /** `${uid}:${id}` — the store key, so two accounts on one browser never collide. */
  key: string
  /** The account that wrote it. Indexed, so a removal can take exactly its own rows. */
  uid: string
  /** Widget id or library-entry id — the same key the preview is stored under. */
  id: string
  /** The downscaled JPEG data URL. */
  dataUrl: string
  /** Last write, for oldest-first eviction. */
  updatedAt: number
}

const rowKey = (uid: string, id: string) => `${uid}:${id}`

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(POSTER_DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'key' })
          // Eviction walks oldest-first; without the index it would have to read
          // every row (every base64 preview) to find the ones to drop.
          store.createIndex('updatedAt', 'updatedAt')
          // Read and clear per account without touching anyone else's rows.
          store.createIndex('uid', 'uid')
        }
      },
      blocking() {
        // Another tab wants a newer version — let go so it can upgrade.
        void dbPromise?.then((d) => d.close()).catch(() => {})
        dbPromise = null
      },
      terminated() {
        dbPromise = null
      }
    })
    // A rejected open must not poison every later call with the same failure.
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

/**
 * This account's posters, as `id → dataUrl`.
 *
 * One index read on a bounded store, done once per boot before the canvas mounts. It
 * is main-thread work that the boot's own timeout cannot preempt (a getAll's
 * deserialize runs inside the request's task), which is what POSTER_CACHE_MAX is
 * really sizing: measured in Chrome, 96 rows of real previews is ~1.9MB and ~45ms,
 * and it scales about linearly.
 *
 * Any failure (no IndexedDB, a blocked open, a private window) answers "none", which
 * is precisely the behaviour before posters existed.
 */
export async function readPosterCache(uid: string): Promise<Record<string, string>> {
  if (!import.meta.client || !uid) return {}
  try {
    const rows = (await (await db()).getAllFromIndex(STORE, 'uid', uid)) as PosterRow[]
    const out: Record<string, string> = {}
    for (const row of rows) {
      if (row?.id && typeof row.dataUrl === 'string') out[row.id] = row.dataUrl
    }
    return out
  } catch {
    return {}
  }
}

/** Drop the oldest rows until the store is back inside POSTER_CACHE_MAX. */
async function evict(database: IDBPDatabase): Promise<void> {
  const tx = database.transaction(STORE, 'readwrite')
  const over = (await tx.store.count()) - POSTER_CACHE_MAX
  if (over <= 0) {
    await tx.done
    return
  }
  let cursor = await tx.store.index('updatedAt').openCursor()
  for (let dropped = 0; cursor && dropped < over; dropped++) {
    await cursor.delete()
    cursor = await cursor.continue()
  }
  await tx.done
}

/**
 * Remember these previews for the next boot.
 *
 * Pass ONLY what changed. Callers already know — they hold the in-memory map this is a
 * copy of — and having them diff is what keeps a boot from re-reading (and re-stamping)
 * every cached row just to discover it is unchanged.
 */
export async function writePosterCache(uid: string, entries: Record<string, string>): Promise<void> {
  if (!import.meta.client || !uid) return
  const ids = Object.keys(entries)
  if (!ids.length) return
  try {
    const database = await db()
    const tx = database.transaction(STORE, 'readwrite')
    const now = Date.now()
    let wrote = 0
    for (const id of ids) {
      const dataUrl = entries[id]
      if (!dataUrl) continue
      await tx.store.put({ key: rowKey(uid, id), uid, id, dataUrl, updatedAt: now } satisfies PosterRow)
      wrote++
    }
    await tx.done
    // Eviction is housekeeping on a cache of copies: a failure costs one boot's
    // posters, so it must never reach the user through safeIdbWrite's toast.
    if (wrote) void evict(database).catch(() => {})
  } catch {
    // Best-effort: a poster that isn't cached just isn't shown next boot.
  }
}

/** Forget one preview — the account no longer has it. */
export async function dropPosterCache(uid: string, id: string): Promise<void> {
  if (!import.meta.client || !uid) return
  try {
    await (await db()).delete(STORE, rowKey(uid, id))
  } catch {
    /* best-effort */
  }
}

/** Forget one ACCOUNT's previews — "remove this account from this device" means the
 *  pictures of its dashboards go too, and that flow never reaches wipeLocalData. */
export async function clearPosterCacheFor(uid: string): Promise<void> {
  if (!import.meta.client || !uid) return
  try {
    const database = await db()
    const tx = database.transaction(STORE, 'readwrite')
    for (const key of await tx.store.index('uid').getAllKeys(uid)) await tx.store.delete(key)
    await tx.done
  } catch {
    /* best-effort */
  }
}

/** Forget everything. Called on a device wipe and by tests. */
export async function clearPosterCache(): Promise<void> {
  if (!import.meta.client) return
  try {
    await (await db()).clear(STORE)
  } catch {
    /* best-effort */
  }
}

/** Test hook: drop the cached handle so a fresh fake IndexedDB is picked up. */
export function __resetPosterDb(): void {
  void dbPromise?.then((d) => d.close()).catch(() => {})
  dbPromise = null
}
