// THE DEVICE SNAPSHOT OF THE DOC CACHE — what turns a 20-second boot into a delta pull.
//
// The cloud boot used to download EVERY doc of the account (74k on a long-lived one) and
// rebuild the in-memory cache from nothing, every time, before the canvas could paint.
// The cache already has everything a delta needs — a watermark, tombstones that are never
// purged, tie-safe keyset pulls — it just forgot all of it on reload. This module keeps
// the cache on the device, so the next boot reads it locally and asks the server only for
// rows newer than the watermark the snapshot was cut at.
//
// A CACHE, NEVER A RECORD. Every row is a copy of something user_docs already holds.
// Losing the lot costs one slow boot, so every operation is best-effort: no IndexedDB, a
// blocked upgrade, a quota error all degrade to "no snapshot", never to an error.
//
// CORRECTNESS RULES (each one is a way a snapshot could silently lie):
//   * It is only trusted when `complete` is set, and that is written in the SAME
//     transaction as the last row of a rebuild — a rebuild interrupted by a closed tab
//     leaves an incomplete snapshot, which the next boot ignores and rebuilds.
//   * The watermark stored with a batch is captured at the instant the batch is CUT from
//     the queue, never later. Mutations that arrive after the cut are in a later batch, so
//     the stored watermark can lag the stored rows but never lead them.
//   * It is every non-deferred collection and nothing else. The deferred ones (previews,
//     usage, notices, copilot) are huge, append-only and pulled in full after 'ready'
//     exactly as before — the snapshot must not become a second place they can go stale.
//   * It expires (MAX_AGE_MS): a periodic full pull is the backstop for anything a delta
//     cannot see, e.g. a local optimistic write the server later refused.
//   * It is scoped by account, dropped on sign-out / device wipe, and never read for a
//     different uid.
//   * ONE TAB WRITES. Two tabs of one account share this database, and a snapshot is only
//     meaningful as the image of a single cache: interleaved batches from two caches at
//     different points in the feed can pair an older row with a newer watermark (the delta
//     then never re-sends it), and one tab's rebuild can be marked `complete` by another
//     tab's batch while it is half written — a closed tab would then leave a "complete"
//     snapshot with documents missing. So the tab that wins an exclusive Web Lock for the
//     account is the only writer; the others only read. Where Web Locks do not exist the
//     tab writes, exactly as before.
import { deleteDB, openDB, type IDBPDatabase } from 'idb'
import { setCacheObserver, type CacheObserver } from '~/sync/cache'
import type { DocCollection } from '~/sync/docTypes'

export const SNAPSHOT_DB_NAME = 'nexow-docs-snapshot'
/** 2 because a v1 database with NO stores can exist (anything that opened the name without
 *  an upgrade handler creates one, and a plain `openDB(name, 1)` then finds it "current" and
 *  never builds the stores — the snapshot would silently never work on that device). The
 *  upgrade is additive, so bumping the version makes every such database build its stores. */
const DB_VERSION = 2
const DOCS = 'docs'
const META = 'meta'
/** Bump when the stored shape changes: an older snapshot is then ignored, not migrated. */
// 2: widget versions/chat/data left the snapshot (they load per widget, see ~/sync/residency).
const SNAPSHOT_SCHEMA = 2
/** A snapshot older than this is rebuilt from a full pull (see the header). */
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3600 * 1000
const WRITE_BATCH = 1500
const READ_BATCH = 3000
const FLUSH_DELAY_MS = 1200

interface DocRowStored {
  key: string
  uid: string
  collection: DocCollection
  docId: string
  data: unknown
}
interface MetaRow {
  uid: string
  schema: number
  complete: boolean
  watermark: string
  builtAt: number
}

export interface LoadedSnapshot {
  entries: [DocCollection, string, unknown][]
  watermark: string
  builtAt: number
}

let dbPromise: Promise<IDBPDatabase> | null = null

function openSnapshotDb(): Promise<IDBPDatabase> {
  return openDB(SNAPSHOT_DB_NAME, DB_VERSION, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(DOCS)) database.createObjectStore(DOCS, { keyPath: 'key' })
      if (!database.objectStoreNames.contains(META)) database.createObjectStore(META, { keyPath: 'uid' })
    },
    blocking() {
      void dbPromise?.then((d) => d.close()).catch(() => {})
      dbPromise = null
    }
  })
}

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const d = await openSnapshotDb()
      if (d.objectStoreNames.contains(DOCS) && d.objectStoreNames.contains(META)) return d
      // A database at this version without its stores (an upgrade that never completed, or
      // something else opened the name): it holds nothing of ours, so rebuild it from scratch
      // rather than leave the snapshot silently dead for this device.
      d.close()
      await deleteDB(SNAPSHOT_DB_NAME)
      return openSnapshotDb()
    })()
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

const KEY_SEP = '\0'
const docKey = (uid: string, c: string, id: string) => `${uid}${KEY_SEP}${c}${KEY_SEP}${id}`
const uidRange = (uid: string) => IDBKeyRange.bound(`${uid}${KEY_SEP}`, `${uid}${KEY_SEP}￿`)

/** Collections the snapshot never holds. Injected (not imported) so this stays a leaf
 *  module: the replicator owns the list and hands it over at bind time. */
let _excluded: ReadonlySet<string> = new Set()

// ---------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------

const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0))

/**
 * The account's snapshot, or null when there is none worth trusting (absent,
 * incomplete, other schema, expired, or any read failure). Streams the rows in batches
 * and yields between them, so a large account's deserialize never becomes one long task.
 */
export async function readBootSnapshot(uid: string, now = Date.now()): Promise<LoadedSnapshot | null> {
  try {
    if (typeof indexedDB === 'undefined') return null
    const d = await db()
    const meta = (await d.get(META, uid)) as MetaRow | undefined
    if (!meta || !meta.complete || meta.schema !== SNAPSHOT_SCHEMA || !meta.watermark) return null
    if (now - meta.builtAt > SNAPSHOT_MAX_AGE_MS) return null
    const entries: [DocCollection, string, unknown][] = []
    let range: IDBKeyRange = uidRange(uid)
    for (;;) {
      const batch = (await d.getAll(DOCS, range, READ_BATCH)) as DocRowStored[]
      for (const r of batch) if (!_excluded.has(r.collection)) entries.push([r.collection, r.docId, r.data])
      if (batch.length < READ_BATCH) break
      range = IDBKeyRange.bound(batch[batch.length - 1]!.key, `${uid}${KEY_SEP}￿`, true, false)
      await yieldToMain()
    }
    return { entries, watermark: meta.watermark, builtAt: meta.builtAt }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------

export type SnapshotMutation =
  | { c: DocCollection; id: string; data: unknown }
  | { c: DocCollection; id: string; del: true }

type Op = SnapshotMutation

let _uid = ''
let _queue = new Map<string, Op>()
let _timer: ReturnType<typeof setTimeout> | null = null
let _chain: Promise<void> = Promise.resolve()
let _building = false
let _builtAt = 0
let _watermarkFn: () => string = () => ''
let _broken = false
let _generation = 0
/** While held, mutations stay queued but nothing is written. The boot holds across the
 *  delta pull so a batch cannot land against the pre-seed cache. */
let _held = false

/** Whether THIS tab owns the snapshot: true = yes, false = another tab does, null = still
 *  asking the lock manager (mutations queue meanwhile and are dropped if the answer is no). */
let _writer: boolean | null = true
let _writerSettled: Promise<boolean> = Promise.resolve(true)
let _claimId = 0
let _claimUid = ''
let _lockHold: (() => void) | null = null
const WRITER_LOCK_PREFIX = 'nexow-docs-snapshot:'

function releaseWriterLock(): void {
  const hold = _lockHold
  _lockHold = null
  hold?.()
}

/** Ask for the account's writer lock. Held for the life of the tab (the browser releases it
 *  when the page goes away) or until the account is unbound. */
function claimWriter(uid: string): void {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks || typeof locks.request !== 'function') {
    _writer = true
    _writerSettled = Promise.resolve(true)
    return
  }
  // The same account asked for again by this tab (a retried boot): keep the claim in hand —
  // releasing it to re-ask races our own release and could lock this tab out.
  if (_claimUid === uid && (_writer === null || _lockHold)) return
  releaseWriterLock()
  _claimUid = uid
  _writer = null
  const claim = ++_claimId
  _writerSettled = new Promise<boolean>((settle) => {
    locks
      .request(`${WRITER_LOCK_PREFIX}${uid}`, { mode: 'exclusive', ifAvailable: true }, (lock) => {
        // Not available (another tab writes), or this claim was overtaken while it waited.
        if (!lock || claim !== _claimId) {
          settle(false)
          return undefined
        }
        settle(true)
        return new Promise<void>((release) => {
          _lockHold = release
        })
      })
      .catch(() => settle(false))
  })
  void _writerSettled.then((ok) => {
    if (claim !== _claimId) return
    _writer = ok
    if (!ok) {
      _queue = new Map()
      _building = false
    } else if (_queue.size || _building) {
      schedule()
    }
  })
}

function schedule(): void {
  if (_timer || _broken || _held) return
  _timer = setTimeout(() => {
    _timer = null
    void flush()
  }, FLUSH_DELAY_MS)
}

/** Cut the queue NOW (so the watermark captured with it can never lead its rows) and
 *  write it. Serialised on one chain: batches land in the order they were cut. */
function flush(): Promise<void> {
  const uid = _uid
  if (!uid || _broken || _held || _writer !== true || (!_queue.size && !_building)) return _chain
  const gen = _generation
  const ops = [..._queue.values()]
  const keys = [..._queue.keys()]
  const cut = ops.slice(0, WRITE_BATCH)
  const rest = ops.slice(WRITE_BATCH)
  _queue = new Map()
  for (let i = WRITE_BATCH; i < ops.length; i++) _queue.set(keys[i]!, ops[i]!)
  const finishing = _building && !rest.length
  // Captured at the cut — see the header.
  const mark = _watermarkFn()
  _chain = _chain
    .then(async () => {
      if (gen !== _generation || _uid !== uid) return
      const d = await db()
      const tx = d.transaction([DOCS, META], 'readwrite')
      const docs = tx.objectStore(DOCS)
      for (const op of cut) {
        const key = docKey(uid, op.c, op.id)
        if ('del' in op) void docs.delete(key)
        else void docs.put({ key, uid, collection: op.c, docId: op.id, data: op.data } satisfies DocRowStored)
      }
      if (finishing || !_building) {
        // `complete` only ever turns true in the transaction that writes a rebuild's last
        // batch; after that every batch just advances the watermark.
        if (finishing) _builtAt = Date.now()
        if (_builtAt && mark) {
          void tx.objectStore(META).put({
            uid,
            schema: SNAPSHOT_SCHEMA,
            complete: true,
            watermark: mark,
            builtAt: _builtAt
          } satisfies MetaRow)
        }
      }
      await tx.done
      if (finishing && gen === _generation) _building = false
    })
    .catch((e) => {
      // Quota, a blocked upgrade, a torn-down database: stop trying this session. The
      // incomplete/absent meta means the next boot does the full pull it always did.
      // Said out loud: a silent failure here cost every boot the full pull for weeks.
      console.warn('[nexow] snapshot: write failed, next boot pulls everything', e)
      _broken = true
      void dropSnapshotFor(uid)
    })
    .then(() => {
      if (_queue.size && !_broken && gen === _generation) void flush()
    })
  return _chain
}

/**
 * The row as IndexedDB will accept it. A doc written locally arrives as whatever the
 * caller held — a Vue reactive proxy, as often as not — and `put` of a proxy throws
 * DataCloneError. One such row used to break the writer, which then DROPPED the whole
 * snapshot (measured: complete at +3s after boot, gone by +10s, every boot paying the
 * full pull). Docs are JSON by contract (that is how they reach the cloud), so a JSON
 * round-trip is both the cheapest and the exact plain copy. Rows that cannot be
 * serialized are skipped, loudly, rather than taking the snapshot down.
 * A top-level `undefined` is not a JSON value. The primitive fast path used to
 * hand it through; it is stored as null, the same way an undefined array hole is.
 */
function plain(data: unknown): unknown {
  if (data === undefined) return null
  if (data === null || typeof data !== 'object') return data
  return JSON.parse(JSON.stringify(data))
}

let _warnedRow = false

const observer: CacheObserver = {
  set(c, id, data) {
    if (!_uid || _writer === false || _excluded.has(c)) return
    let copy: unknown
    try {
      copy = plain(data)
    } catch (e) {
      if (!_warnedRow) {
        _warnedRow = true
        console.warn(`[nexow] snapshot: ${c} ${id} is not serializable and was not mirrored`, e)
      }
      return
    }
    // Same key flush writes (`uid, collection, id`). An empty uid would coalesce two
    // accounts' docs onto one entry and would not match the range the snapshot is read by.
    _queue.set(docKey(_uid, c, id), { c, id, data: copy })
    schedule()
  },
  remove(c, id) {
    if (!_uid || _writer === false || _excluded.has(c)) return
    _queue.set(docKey(_uid, c, id), { c, id, del: true })
    schedule()
  },
  reset() {
    // Another tab owns the snapshot: its rows are not ours to drop.
    if (!_uid || _writer === false) return
    // A full pull is replacing the working set: the old snapshot is no longer a prefix of
    // anything, so drop it and rebuild from the rows about to be set.
    _generation++
    _queue = new Map()
    _building = true
    _builtAt = 0
    _held = false
    const uid = _uid
    const gen = _generation
    _chain = _chain
      .then(async () => {
        // Still asking the lock manager: the rebuild only starts if the answer is yes.
        if (!(await _writerSettled)) return
        const d = await db()
        const tx = d.transaction([DOCS, META], 'readwrite')
        void tx.objectStore(DOCS).delete(uidRange(uid))
        void tx.objectStore(META).delete(uid)
        await tx.done
      })
      .catch(() => {
        _broken = true
      })
    // Kick the writer once the rows have been set (they arrive synchronously after this).
    queueMicrotask(() => {
      if (gen === _generation && !_broken) void flush()
    })
  }
}

/**
 * Start mirroring the cache for `uid`. Called by the boot BEFORE the cache is filled, so
 * a full pull is captured as a rebuild and a snapshot-seeded boot just keeps it current.
 * `excluded` is the replicator's deferred-collection list; `watermark` reads the cache's.
 */
export function bindBootSnapshot(
  uid: string,
  opts: { excluded: readonly string[]; watermark: () => string; builtAt?: number }
): void {
  if (typeof indexedDB === 'undefined') return
  if (_uid !== uid) _generation++
  _uid = uid
  _excluded = new Set(opts.excluded)
  _watermarkFn = opts.watermark
  _queue = new Map()
  _broken = false
  _building = false
  _builtAt = opts.builtAt ?? 0
  _held = false
  claimWriter(uid)
  setCacheObserver(observer)
  if (typeof document !== 'undefined' && !_exitBound) {
    _exitBound = true
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flushBootSnapshot()
    })
  }
}
let _exitBound = false

/** Stop mirroring (logout / account switch). Pending rows are dropped, not written: the
 *  snapshot of an account must never receive another account's mutations. */
export function unbindBootSnapshot(): void {
  _generation++
  _claimId++
  releaseWriterLock()
  _claimUid = ''
  _writer = true
  _writerSettled = Promise.resolve(true)
  _uid = ''
  _queue = new Map()
  _building = false
  _held = false
  if (_timer) clearTimeout(_timer)
  _timer = null
  setCacheObserver(null)
}

/** Pause writes without dropping the queue. The boot holds from bind until the seed is
 *  in the cache, so a flush cannot persist edits that the seed is about to discard. */
export function holdBootSnapshot(held: boolean): void {
  _held = held
  if (!held && !_broken && _queue.size) schedule()
}

/** Take every queued edit off the writer and invalidate a batch already in flight, so it
 *  cannot land ahead of the seed. Callers replay the result onto the cache AFTER the seed. */
export function detachBootMutations(): SnapshotMutation[] {
  if (_timer) clearTimeout(_timer)
  _timer = null
  _generation++
  const ops = [..._queue.values()]
  _queue = new Map()
  return ops
}

/** Remember when this snapshot was built so later batches advance its watermark.
 *  Does not touch the queue — unlike a second bindBootSnapshot. */
export function stampBootSnapshot(builtAt: number): void {
  if (!_uid || !builtAt) return
  _builtAt = builtAt
  _building = false
}

/** Write whatever is pending now (tab hidden, tests) — all of it, across batches.
 *  A held writer is left queued: flushing now would persist edits the seed is about to discard. */
export async function flushBootSnapshot(): Promise<void> {
  if (_timer) clearTimeout(_timer)
  _timer = null
  if (_held) return
  // A tab that does not own the snapshot has nothing to write.
  if (!(await _writerSettled)) return
  for (let i = 0; i < 10_000; i++) {
    await flush()
    await _chain
    if (_broken || (!_queue.size && !_building)) return
  }
}

async function dropSnapshotFor(uid: string): Promise<void> {
  try {
    const d = await db()
    const tx = d.transaction([DOCS, META], 'readwrite')
    void tx.objectStore(DOCS).delete(uidRange(uid))
    void tx.objectStore(META).delete(uid)
    await tx.done
  } catch {
    /* best-effort */
  }
}

/** "Remove this account from this device" / privacy-mode activation. */
export async function clearBootSnapshotFor(uid: string): Promise<void> {
  if (_uid === uid) unbindBootSnapshot()
  await dropSnapshotFor(uid)
}

/** Every account's snapshot, on this device. Privacy mode moves the data local and wipes
 *  the cloud copy — a snapshot of the old cloud state would be a stale second truth the
 *  day the account returns to cloud. */
export async function clearAllBootSnapshots(): Promise<void> {
  unbindBootSnapshot()
  try {
    const d = await dbPromise?.catch(() => null)
    d?.close()
  } catch {
    /* best-effort */
  }
  dbPromise = null
  try {
    if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(SNAPSHOT_DB_NAME)
  } catch {
    /* best-effort — a blocked delete clears on the next boot's wipe */
  }
}

/** Test hook. */
export function __resetBootSnapshot(): void {
  unbindBootSnapshot()
  _chain = Promise.resolve()
  _broken = false
  dbPromise = null
}
