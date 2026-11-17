// The outbox journal's second tier: IndexedDB, for when localStorage cannot hold it.
//
// THE GAP IT CLOSES. The outbox journal (outbox.ts, JOURNAL_KEY) is ONE localStorage string
// holding every unacknowledged write, code trees included. localStorage is ~5 MB, and a
// bulk save (the examples pack: ~100 widgets with versions and chat) or one large widget
// exceeds it. `writeJournal` swallowed that error, so the "safety net" that the exit-flush
// comment says durability rests on silently did not exist, exactly when the most data was
// at stake. IndexedDB has no such cap.
//
// Contract: this store always mirrors the CURRENT unacknowledged set when localStorage
// could not take it (writeJournal replaces it wholesale; it is emptied as soon as the
// localStorage journal fits again or the queue is empty). Replay only fills EMPTY queue
// slots, so a stale row here can never overwrite something this session already wrote.

import { openDB, type IDBPDatabase } from 'idb'

const DB_NAME = 'nexow-sync-journal'
const STORE = 'rows'
const VERSION = 1

let dbPromise: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  dbPromise ??= openDB(DB_NAME, VERSION, {
    upgrade(d) {
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE)
    }
  }).catch((e) => {
    dbPromise = null // a failed open must not poison every later call
    throw e
  })
  return dbPromise
}

export const overflowAvailable = (): boolean => typeof indexedDB !== 'undefined'

/** Replace the overflow journal with exactly these rows. Resolves false when it could not
 *  be made durable, which the caller must surface (never swallow). */
export async function saveOverflow(rows: readonly unknown[], keyOf: (row: never) => string): Promise<boolean> {
  if (!overflowAvailable()) return false
  try {
    const d = await db()
    const tx = d.transaction(STORE, 'readwrite')
    await tx.store.clear()
    for (const row of rows) await tx.store.put(row, keyOf(row as never))
    await tx.done
    return true
  } catch {
    return false
  }
}

export async function loadOverflow<T = unknown>(): Promise<T[]> {
  if (!overflowAvailable()) return []
  try {
    return (await (await db()).getAll(STORE)) as T[]
  } catch {
    return []
  }
}

export async function clearOverflow(): Promise<void> {
  if (!overflowAvailable()) return
  try {
    await (await db()).clear(STORE)
  } catch {
    /* nothing to clear is fine */
  }
}

/** Tests: forget the cached connection so a fresh fake-indexeddb is opened. */
export function __resetOverflow(): void {
  dbPromise = null
}
