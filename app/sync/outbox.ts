// The write side of cloud mode: local mutations enqueue here, apply to the in-memory
// cache immediately (optimistic — the UI reads the cache), and flush to Supabase as
// batched upserts on a per-collection trailing debounce.
//
// Correctness properties, each of which closes a real failure mode:
//
//  * ONE batch = one PostgREST upsert = one SQL statement — a multi-doc mutation
//    (widget delete cascading into link/state/thumbnail tombstones) commits
//    atomically, preserving the single-IDB-transaction semantics of the local driver.
//  * Every write is stamped with the ACCOUNT it belongs to at enqueue time; the flush
//    drops writes whose stamp doesn't match the live session. This is the backstop
//    against the classic switch corruption: a tab authenticated as account B must
//    never push account A's in-memory state into B's rows.
//  * Flush gates on liveUid() (never uid()) — an expired token skips quietly and
//    retries, instead of firing doomed RLS-rejected requests from a throttled
//    background tab (the stale-token lesson from snapshot sync).
//  * Failed batches stay queued and retry with capped backoff; the status ref lets
//    the header indicator show 'syncing'/'offline' honestly.
//
// Device bookkeeping (device id) lives under the 'nexow-sync-' localStorage prefix,
// which exportBundle deliberately excludes — new keys here MUST keep that prefix or
// they leak into privacy-mode backups.

import { ref, type Ref } from 'vue'
import type { DocCollection, DocWrite } from '~/sync/docTypes'
import { FLUSH_TIER_MS, JOURNALLED_COLLECTIONS } from '~/sync/docTypes'
import { cacheDelete, cacheSet } from '~/sync/cache'
import { syncClient, liveUid, uid } from '~/sync/session'

const DEVICE_KEY = 'nexow-sync-device'
/**
 * On-disk journal of queued-but-unflushed writes. Keeps the 'nexow-sync-' prefix so
 * exportBundle keeps excluding it (see the module header).
 *
 * WHY: cloud mode was strictly LESS durable than privacy mode. A privacy-mode write hits
 * IndexedDB synchronously and is committed before the call returns; a cloud write only
 * entered an in-memory Map and waited out a debounce tier (1s for widget records) with
 * nothing on disk. Closing or killing the tab inside that window lost the write outright
 * — and the exit hook was a plain non-keepalive fetch from a document being discarded,
 * which browsers routinely drop. For the widget chat that meant the user's FIRST message
 * could vanish, which is the whole "I came back and the widget was gone" complaint.
 *
 * The journal makes the queue survive the tab. It is on disk by the end of the JS turn that
 * enqueued (a microtask, so a burst of writes costs ONE rewrite, not one per write), which a
 * tab kill cannot interleave with, so even a hard kill leaves it behind, and the next boot
 * replays it.
 */
const JOURNAL_KEY = 'nexow-sync-outbox'
/** Rows per upsert batch — well under PostgREST body limits even with ~1MB widget
 *  records; a mode migration uploading everything just sends several batches. */
const MAX_BATCH_ROWS = 50
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

export type OutboxStatus = 'idle' | 'pending' | 'flushing' | 'offline'

interface QueuedWrite extends DocWrite {
  /** The account this write belongs to (claims uid at enqueue). */
  userId: string
}

let _tabId: string | null = null
let _deviceId: string | null = null
// Coalesced queue: one slot per (collection, docId) — the latest write wins.
const _queue = new Map<string, QueuedWrite>()
const _timers = new Map<DocCollection, ReturnType<typeof setTimeout>>()
let _flushing: Promise<boolean> | null = null
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _retryAttempt = 0

const _status: Ref<OutboxStatus> = ref('idle')
const _lastError: Ref<string | null> = ref(null)

export function outboxStatus(): Ref<OutboxStatus> {
  return _status
}

export function outboxError(): Ref<string | null> {
  return _lastError
}

export function pendingWrites(): number {
  return _queue.size
}

/** One coalescing slot per (collection, docId). NUL can't appear in either part, so
 *  the key never collides — and every queue access MUST build it here (a mismatched
 *  separator once made hasPendingWrite miss everything, silently disabling the
 *  pending-writes shadow). */
function queueKey(collection: DocCollection, docId: string): string {
  return `${collection}\0${docId}`
}

// ---------------------------------------------------------------------------------
// Journal — the queue's on-disk shadow (see JOURNAL_KEY).
// ---------------------------------------------------------------------------------

/** Anything worth surviving the tab? (Telemetry tiers are deliberately not journalled.) */
function journalWorthy(w: QueuedWrite): boolean {
  return JOURNALLED_COLLECTIONS.has(w.collection)
}

let _journalDirty = false

/** Mark the journal stale and rewrite it ONCE at the end of this turn. The rewrite is
 *  O(every journalled write queued), so doing it per enqueue made a burst of N writes
 *  (a widget's ctx.store samples, a batched enqueueDocs) cost O(N^2) bytes of
 *  JSON.stringify + localStorage. A microtask runs before the event loop yields, i.e.
 *  before the browser can unload or kill the page, so the durability promise is intact. */
function scheduleJournalWrite(): void {
  if (_journalDirty) return
  _journalDirty = true
  queueMicrotask(() => {
    if (_journalDirty) writeJournal()
  })
}

/** Rewrite the journal from the live queue, now. Callers that must not wait for the
 *  microtask (flush completion, clear, replay) use this directly. */
function writeJournal(): void {
  _journalDirty = false
  if (typeof localStorage === 'undefined') return
  try {
    const rows = [..._queue.values()].filter(journalWorthy)
    if (!rows.length) localStorage.removeItem(JOURNAL_KEY)
    else localStorage.setItem(JOURNAL_KEY, JSON.stringify(rows))
  } catch {
    // A full/blocked quota must never break the in-memory write path — the journal is a
    // recovery aid, not the source of truth.
  }
}

/**
 * Re-queue journalled writes left behind by a tab that died before flushing, for the
 * given account only. Called once the session is known (see replicator boot).
 *
 * Newer in-memory writes WIN: a replayed write only fills an empty coalescing slot, so
 * replaying can never resurrect stale content over something this session already wrote.
 */
export function replayJournal(userId: string): number {
  if (typeof localStorage === 'undefined' || !userId) return 0
  let rows: QueuedWrite[] = []
  try {
    const raw = localStorage.getItem(JOURNAL_KEY)
    if (!raw) return 0
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) rows = parsed as QueuedWrite[]
  } catch {
    // Corrupt journal: drop it rather than retrying a bad parse every boot.
    try { localStorage.removeItem(JOURNAL_KEY) } catch { /* ignore */ }
    return 0
  }

  let replayed = 0
  const touched = new Set<DocCollection>()
  for (const w of rows) {
    if (!w || typeof w.collection !== 'string' || typeof w.docId !== 'string') continue
    // Cross-account guard, same rule the flush applies: never replay another account's
    // writes into this session.
    if (w.userId !== userId) continue
    const key = queueKey(w.collection, w.docId)
    if (_queue.has(key)) continue
    _queue.set(key, { collection: w.collection, docId: w.docId, data: w.data ?? null, userId })
    // Re-apply optimistically so the UI shows the recovered write immediately, exactly as
    // the original enqueue did. Remote rows for these docs are shadowed while queued.
    if (w.data == null) cacheDelete(w.collection, w.docId)
    else cacheSet(w.collection, w.docId, w.data)
    touched.add(w.collection)
    replayed++
  }
  if (replayed) {
    writeJournal()
    _status.value = 'pending'
    for (const c of touched) scheduleFlush(c)
  }
  return replayed
}

/** How many writes are sitting in the on-disk journal (diagnostics/tests). */
export function journalledWrites(): number {
  if (typeof localStorage === 'undefined') return 0
  try {
    const raw = localStorage.getItem(JOURNAL_KEY)
    if (!raw) return 0
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.length : 0
  } catch {
    return 0
  }
}

// ---------------------------------------------------------------------------------
// Flush listeners — how the replicator learns that a doc's pending write has cleared.
// ---------------------------------------------------------------------------------

const _flushListeners = new Set<() => void>();

/** Notified after every successful drain. The replicator uses this to re-read remote
 *  rows it deferred while a local write shadowed them. */
export function onOutboxFlushed(fn: () => void): () => void {
  _flushListeners.add(fn)
  return () => _flushListeners.delete(fn)
}

/** Is a local write for this doc still queued? The replicator skips applying a remote
 *  row over a doc with a pending local write — the local edit wins and flushes soon
 *  (the standard pending-writes shadow, so typing never loses to a realtime echo). */
export function hasPendingWrite(collection: DocCollection, docId: string): boolean {
  return _queue.has(queueKey(collection, docId))
}

/** This tab's writer identity, embedded in every row for realtime echo suppression.
 *  Per-TAB (not per-device): sibling tabs each hold their own cache and converge via
 *  the realtime feed, so they must NOT suppress each other's events. */
export function originId(): string {
  if (!_tabId) {
    _tabId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  }
  if (!_deviceId) {
    try {
      _deviceId = localStorage.getItem(DEVICE_KEY)
      if (!_deviceId) {
        _deviceId = crypto.randomUUID()
        localStorage.setItem(DEVICE_KEY, _deviceId)
      }
    } catch {
      _deviceId = 'mem'
    }
  }
  return `${_deviceId.slice(0, 8)}:${_tabId}`
}

// Account-switch barrier: between "the session became the target's" and "the target
// is hydrated + rehydrated", NOTHING may enqueue. A persist debounce that survived
// the settle (widget state, thumbnails, appearance) would otherwise carry the
// OUTGOING account's data but be stamped with the TARGET's uid — sailing straight
// past the cross-account flush guard and into the wrong account's rows.
let _frozen = false

export function freezeOutbox(): void {
  _frozen = true
}

export function unfreezeOutbox(): void {
  _frozen = false
}

/**
 * Queue a write (tombstone when data is null) and apply it to the cache now.
 * No-ops quietly when signed out — the caller-side mode gate should prevent that,
 * but a race during logout must not throw out of a fire-and-forget store write.
 */
export function enqueueDoc(collection: DocCollection, docId: string, data: unknown | null): void {
  if (_frozen) return
  const userId = uid()
  if (!userId) return
  if (data == null) cacheDelete(collection, docId)
  else cacheSet(collection, docId, data)
  _queue.set(queueKey(collection, docId), { collection, docId, data, userId })
  _status.value = 'pending'
  // On disk by the end of this turn, well before the debounce window closes, so the
  // write survives the tab dying inside it (the window this write is about to spend waiting).
  if (JOURNALLED_COLLECTIONS.has(collection)) scheduleJournalWrite()
  scheduleFlush(collection)
}

/** Queue several writes as one atomic batch intent (they flush together because the
 *  queue drains fully on each flush). */
export function enqueueDocs(writes: DocWrite[]): void {
  for (const w of writes) enqueueDoc(w.collection, w.docId, w.data)
}

function scheduleFlush(collection: DocCollection): void {
  // The FIRST enqueue's deadline stands — never re-armed by later writes. A widget
  // persisting state every 1–2s would otherwise reset a trailing 3s timer forever
  // and its whole tier would never flush (unbounded latency, unbounded loss window
  // on a crash). Coalescing still happens: everything queued inside the window
  // rides the one flush.
  if (_timers.has(collection)) return
  const delay = FLUSH_TIER_MS[collection] ?? 1000
  _timers.set(
    collection,
    setTimeout(() => {
      _timers.delete(collection)
      void flushOutbox()
    }, delay)
  )
}

function clearTimers(): void {
  for (const t of _timers.values()) clearTimeout(t)
  _timers.clear()
  if (_retryTimer) {
    clearTimeout(_retryTimer)
    _retryTimer = null
  }
}

/**
 * Drain the queue to Supabase. Safe to call concurrently (single-flight) and safe to
 * call with an empty queue. Returns true when the queue is empty afterwards.
 *
 * Awaited by the hard barriers: logout, account switch, privacy-mode moves, and the
 * pagehide flush — anything that must not lose the debounce window.
 */
export async function flushOutbox(): Promise<boolean> {
  if (_flushing) return _flushing
  _flushing = doFlush().finally(() => {
    _flushing = null
  })
  return _flushing
}

async function doFlush(): Promise<boolean> {
  if (_queue.size === 0) {
    _status.value = 'idle'
    return true
  }
  const client = syncClient()
  if (!client) return false
  const live = await liveUid()
  if (!live) {
    // No recoverable session: skip quietly (sign-out mid-write, throttled refresh).
    // Writes stay queued; a later flush after re-auth delivers or drops them.
    _status.value = 'offline'
    return false
  }

  // Snapshot + drain the queue up front so writes enqueued DURING the network call
  // queue fresh behind this flush instead of being lost or double-sent.
  const snapshot = [..._queue.values()]
  _queue.clear()

  // The cross-account guard: drop anything stamped for a different account than the
  // live session (a switch happened between enqueue and flush).
  const own = snapshot.filter((w) => w.userId === live)

  _status.value = 'flushing'
  const origin = originId()
  for (let i = 0; i < own.length; i += MAX_BATCH_ROWS) {
    const batch = own.slice(i, i + MAX_BATCH_ROWS).map((w) => ({
      user_id: live,
      collection: w.collection,
      doc_id: w.docId,
      data: w.data,
      deleted: w.data == null,
      origin
    }))
    const { error } = await client
      .from('user_docs')
      .upsert(batch, { onConflict: 'user_id,collection,doc_id' })
    if (error) {
      // Re-queue THIS and all later batches (newer queued writes win over re-queued
      // ones — set() only if the slot is empty) and back off.
      for (const w of own.slice(i)) {
        const key = queueKey(w.collection, w.docId)
        if (!_queue.has(key)) _queue.set(key, w)
      }
      _lastError.value = error.message
      _status.value = 'offline'
      // The re-queued batch is unflushed again — keep the journal honest about it.
      writeJournal()
      scheduleRetry()
      return false
    }
  }
  _retryAttempt = 0
  _lastError.value = null
  _status.value = _queue.size ? 'pending' : 'idle'
  // Everything in this drain is durable server-side now, so its journal entries are no
  // longer needed. (Writes queued DURING the flush are still in _queue and stay journalled.)
  writeJournal()
  // Tell the replicator: any remote row it deferred behind one of these docs can now be
  // re-read safely (see registerDeferredReread in replicator.ts).
  for (const fn of _flushListeners) {
    try {
      fn()
    } catch {
      /* a listener must never break the flush result */
    }
  }
  return _queue.size === 0
}

function scheduleRetry(): void {
  if (_retryTimer) return
  const delay = RETRY_DELAYS_MS[Math.min(_retryAttempt, RETRY_DELAYS_MS.length - 1)]!
  _retryAttempt++
  _retryTimer = setTimeout(() => {
    _retryTimer = null
    void flushOutbox()
  }, delay)
}

/** Drop everything queued (logout wipe / teardown after a completed mode move).
 *  Never call while writes might still matter — flushOutbox() first. */
export function clearOutbox(): void {
  _queue.clear()
  clearTimers()
  _retryAttempt = 0
  _status.value = 'idle'
  _lastError.value = null
  // Dropping the queue must drop its on-disk shadow too, or a logout wipe would leave
  // the next boot replaying the writes it just discarded.
  writeJournal()
}

/** Test hook: reset module state (queue, timers, ids) between cases. */
export function __resetOutbox(): void {
  clearOutbox()
  _tabId = null
  _deviceId = null
  _flushing = null
  _frozen = false
  _flushListeners.clear()
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(JOURNAL_KEY) } catch { /* ignore */ }
  }
}
