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
// Keys are the same id space as the previews themselves — a widget id or a library
// entry id, both crypto.randomUUID(). Two accounts on one browser can therefore never
// read each other's rows: a poster is only ever fetched by an id the caller already
// holds. The rows are still wiped by "sign out & remove from this device"
// (wipeLocalData deletes this database by name), because pictures of the account's
// dashboards are exactly what that action is about.
import { openDB, type IDBPDatabase } from 'idb'
import { safeIdbWrite } from '~/utils/persistence/safeStorage'

export const POSTER_DB_NAME = 'nexow-posters'
const DB_VERSION = 1
const STORE = 'posters'

/** Rows kept on the device. A 480px-long-edge JPEG at q0.82 is tens of KB, so this
 *  bounds the cache to a few MB — comfortably more than any one canvas needs, and
 *  far below the point where a `getAll` on boot would be felt. */
export const POSTER_CACHE_MAX = 240

export interface PosterRow {
  /** Widget id or library-entry id — the same key the preview is stored under. */
  id: string
  /** The downscaled JPEG data URL. */
  dataUrl: string
  /** Last write, for oldest-first eviction. */
  updatedAt: number
}

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(POSTER_DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' })
          // Eviction walks oldest-first; without the index it would have to read
          // every row (every base64 preview) to find the ones to drop.
          store.createIndex('updatedAt', 'updatedAt')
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
 * Every poster this device holds, as `id → dataUrl`.
 *
 * One `getAll` on a bounded store, read once per boot before the canvas mounts. Any
 * failure (no IndexedDB, a blocked open, a private window) answers "none", which is
 * precisely today's behaviour.
 */
export async function readPosterCache(): Promise<Record<string, string>> {
  if (!import.meta.client) return {}
  try {
    const rows = (await (await db()).getAll(STORE)) as PosterRow[]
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
 * Remember these previews for the next boot. Rows already holding the same image are
 * skipped, so folding in the account's whole preview set after the deferred pull is a
 * handful of writes rather than one per preview per boot.
 */
export async function writePosterCache(entries: Record<string, string>): Promise<void> {
  if (!import.meta.client) return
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
      const existing = (await tx.store.get(id)) as PosterRow | undefined
      if (existing?.dataUrl === dataUrl) continue
      await tx.store.put({ id, dataUrl, updatedAt: now } satisfies PosterRow)
      wrote++
    }
    await tx.done
    if (wrote) await safeIdbWrite(evict(database), 'the widget preview cache')
  } catch {
    // Best-effort: a poster that isn't cached just isn't shown next boot.
  }
}

/** Forget one preview — the account no longer has it. */
export async function dropPosterCache(id: string): Promise<void> {
  if (!import.meta.client) return
  try {
    await (await db()).delete(STORE, id)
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
