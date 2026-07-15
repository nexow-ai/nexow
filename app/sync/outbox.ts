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
import { FLUSH_TIER_MS } from '~/sync/docTypes'
import { cacheDelete, cacheSet } from '~/sync/cache'
import { syncClient, liveUid, uid } from '~/sync/session'

const DEVICE_KEY = 'nexow-sync-device'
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
      scheduleRetry()
      return false
    }
  }
  _retryAttempt = 0
  _lastError.value = null
  _status.value = _queue.size ? 'pending' : 'idle'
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
}

/** Test hook: reset module state (queue, timers, ids) between cases. */
export function __resetOutbox(): void {
  clearOutbox()
  _tabId = null
  _deviceId = null
  _flushing = null
  _frozen = false
}
