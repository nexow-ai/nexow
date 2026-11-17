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
//  * …unless the server refused the CONTENT (classifyUpsertError). Then the batch is
//    split until the refusal is pinned to single rows, those remain in terminal local
//    recovery without automatic retries, and everything else lands. Resending a refused batch can only fail the
//    same way, and it used to block every write queued behind it, for good. Atomicity
//    only gives way on that path, where the alternative was nothing committing at all.
//  * Payloads go through pgSafe, so the strings jsonb refuses (NUL, half an emoji) are
//    repaired instead of failing the batch.
//
// Device bookkeeping (device id) lives under the 'nexow-sync-' localStorage prefix,
// which exportBundle deliberately excludes — new keys here MUST keep that prefix or
// they leak into privacy-mode backups.

import { ref, type Ref } from 'vue'
import type { DocCollection, DocWrite } from '~/sync/docTypes'
import { FLUSH_TIER_MS, JOURNALLED_COLLECTIONS } from '~/sync/docTypes'
import { cacheDelete, cacheGet, cacheSet } from '~/sync/cache'
import { pgSafe } from '~/sync/pgSafe'
import { syncClient, liveUid, uid } from '~/sync/session'
import { clearOverflow, loadOverflow, overflowAvailable, saveOverflow } from '~/sync/journalOverflow'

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

/**
 * A change to SOME fields of a doc, merged into the server's current row instead of replacing
 * it. Used for widget heads, where every writer (draft, meta, icon, venues, the active-version
 * pointer...) used to re-upload the WHOLE head from a possibly stale local copy: a device that
 * had not yet seen another's newer pointer wrote the old one back, so edits "did not sync" and
 * widgets reverted or came up empty. A patch can only touch the keys it names.
 */
export interface HeadPatch {
  /** Fields to set (values are the new, complete value of that field). */
  set: Record<string, unknown>
  /** Fields to remove. */
  unset: string[]
  /** What to create the row with if the server has none. Absent = never create (a stale
   *  patch must not resurrect a deleted widget as a stub). */
  create?: Record<string, unknown>
}

interface QueuedWrite extends DocWrite {
  /** The account this write belongs to (claims uid at enqueue). */
  userId: string
  rejected?: { message: string; code: string | null; status: number | null }
  /** Present = a field-level merge (see HeadPatch); `data` is then only the optimistic
   *  local view, never what is sent. */
  patch?: HeadPatch
}

let _tabId: string | null = null
let _deviceId: string | null = null
// Coalesced queue: one slot per (collection, docId) — the latest write wins.
const _queue = new Map<string, QueuedWrite>()
// A network request does not make a row durable. Keep its journal shadow until
// the server acknowledges it, even while the coalescing queue accepts new edits.
const _inFlightWrites = new Map<string, QueuedWrite>()
// Terminal payloads remain durable and shadow remote cache values until a new
// explicit edit supersedes that same owner's key. Never cap/evict accepted data.
const _rejectedWrites = new Map<string, QueuedWrite>()
let _recoveryLoaded = false
const _timers = new Map<DocCollection, ReturnType<typeof setTimeout>>()
let _flushing: Promise<boolean> | null = null
/** The last flush found no client or no live session: do not re-arm against that (spin). */
let _noSession = false
/** patch_user_doc is not deployed on this database: use whole-row writes instead. */
let _patchRpcMissing = false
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
  return _queue.size + rejectedWritesFor().length
}

/** One coalescing slot per (collection, docId). NUL can't appear in either part, so
 *  the key never collides — and every queue access MUST build it here (a mismatched
 *  separator once made hasPendingWrite miss everything, silently disabling the
 *  pending-writes shadow). */
function queueKey(collection: DocCollection, docId: string): string {
  return `${collection}\0${docId}`
}
function ownerKey(write: QueuedWrite): string { return JSON.stringify([write.userId, write.collection, write.docId]) }
function rejectedWritesFor(include: (write: QueuedWrite) => boolean = () => true, ownerId: string | null = uid()): QueuedWrite[] {
  return [..._rejectedWrites.values()].filter(write => write.userId === ownerId && include(write))
}
function recoveryError(writes: QueuedWrite[]): string | null {
  return writes.length ? rejectedSummary(writes.map(write => ({ write, error: write.rejected! }))) : null
}
function loadRejectedRecovery(): void {
  if (_recoveryLoaded || typeof localStorage === 'undefined') return
  let rows: unknown
  try { rows = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? '[]') } catch { return }
  if (Array.isArray(rows)) for (const write of rows as QueuedWrite[]) {
    if (!write || typeof write.userId !== 'string' || typeof write.collection !== 'string' || typeof write.docId !== 'string' || !write.rejected) continue
    _rejectedWrites.set(ownerKey(write), { ...write, rejected: {
      message: typeof write.rejected.message === 'string' ? write.rejected.message.slice(0, 300) : 'This saved write needs an explicit edit before retrying.',
      code: typeof write.rejected.code === 'string' ? write.rejected.code : null,
      status: typeof write.rejected.status === 'number' ? write.rejected.status : null
    } })
  }
  _recoveryLoaded = true
}

/** Recovery/diagnostics may inspect only the signed-in owner's retained payloads. */
export function rejectedOutboxWrites(): QueuedWrite[] {
  loadRejectedRecovery()
  return JSON.parse(JSON.stringify(rejectedWritesFor())) as QueuedWrite[]
}

/** Device cleanup preserves this journal only while refused payloads remain. */
export function hasRejectedOutboxRecovery(): boolean {
  if (_rejectedWrites.size) return true
  if (typeof localStorage === 'undefined') return false
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? '[]')
    return Array.isArray(rows) && rows.some(row => row && typeof row === 'object' && (row as QueuedWrite).rejected)
  } catch { return false }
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
function writeJournal(strict = false): void {
  _journalDirty = false
  let rows: QueuedWrite[] = []
  try {
    loadRejectedRecovery()
    const unacknowledged = new Map(_rejectedWrites)
    for (const write of _inFlightWrites.values()) unacknowledged.set(ownerKey(write), write)
    for (const write of _queue.values()) unacknowledged.set(ownerKey(write), write)
    rows = [...unacknowledged.values()].filter(journalWorthy)
  } catch { /* the in-memory maps cannot realistically throw; an empty journal is the safe reading */ }
  try {
    if (typeof localStorage === 'undefined') throw new Error('Local storage is unavailable')
    if (!rows.length) localStorage.removeItem(JOURNAL_KEY)
    else localStorage.setItem(JOURNAL_KEY, JSON.stringify(rows))
    settleOverflow()
  } catch (error) {
    // localStorage is ~5 MB and the journal holds whole code trees, so a bulk save or one big
    // widget overflows it. That used to be swallowed, leaving NO safety net exactly when the
    // most data was at stake. Spill to IndexedDB (no such cap) and say so if even that fails.
    spillToOverflow(rows)
    // The in-memory write path must never break; explicit durability receipts must fail.
    if (strict) throw error
  }
}

/** Is the on-disk safety net holding? 'overflow' = localStorage was full and IndexedDB took
 *  over; 'unsafe' = neither could, so unflushed writes die with the tab. The UI surfaces it. */
export type JournalHealth = 'ok' | 'overflow' | 'unsafe'
const _journalHealth: Ref<JournalHealth> = ref('ok')
let _overflowUsed = false

export function outboxJournalHealth(): Ref<JournalHealth> {
  return _journalHealth
}

const overflowKey = (w: QueuedWrite): string => `${w.userId}\0${w.collection}\0${w.docId}`

function spillToOverflow(rows: QueuedWrite[]): void {
  if (!rows.length) { settleOverflow(); return }
  if (!overflowAvailable()) { _journalHealth.value = 'unsafe'; return }
  _overflowUsed = true
  _journalHealth.value = 'overflow'
  void saveOverflow(rows, overflowKey).then((ok) => { if (!ok) _journalHealth.value = 'unsafe' })
}

/** localStorage took the journal (or nothing needs journalling): the overflow copy is
 *  stale, and a stale copy replayed at boot could re-upload old content. */
function settleOverflow(): void {
  _journalHealth.value = 'ok'
  if (_overflowUsed) {
    _overflowUsed = false
    void clearOverflow()
  }
}

/** A strict local commit barrier for an explicit Save receipt. This does not
 * wait for the server or assert that synchronization succeeded. */
export function commitOutboxJournal(expectedOwner: string | null = uid()): void {
  if (!expectedOwner || uid() !== expectedOwner) throw new Error('The widget account changed before its changes could be saved')
  if (_frozen) throw new Error('Widget persistence is paused while the account or storage mode changes')
  writeJournal(true)
  if (_frozen || uid() !== expectedOwner) throw new Error('The widget account changed while saving its changes')
  const refused = rejectedWritesFor(() => true, expectedOwner)
  if (refused.length) throw new Error(recoveryError(refused)!)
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
  loadRejectedRecovery()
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

  return replayRows(rows, userId)
}

/** Boot, second half: the IndexedDB overflow journal (see journalOverflow.ts). Async, so
 *  it is awaited right after the synchronous replay. Same rules: only the signed-in
 *  account's writes, and only into EMPTY coalescing slots. */
export async function replayOverflowJournal(userId: string): Promise<number> {
  if (!userId) return 0
  const rows = await loadOverflow<QueuedWrite>()
  return rows.length ? replayRows(rows, userId) : 0
}

function replayRows(rows: QueuedWrite[], userId: string): number {
  let replayed = 0
  const touched = new Set<DocCollection>()
  for (const w of rows) {
    if (!w || typeof w.collection !== 'string' || typeof w.docId !== 'string') continue
    const key = queueKey(w.collection, w.docId)
    // Load foreign terminal recovery without applying it or exposing it to this
    // account; an ordinary account teardown must not delete its only payload.
    if (w.rejected && typeof w.userId === 'string' && _queue.get(key)?.userId !== w.userId) {
      _rejectedWrites.set(ownerKey(w), { ...w, rejected: {
        message: typeof w.rejected.message === 'string' ? w.rejected.message.slice(0, 300) : 'This saved write needs an explicit edit before retrying.',
        code: typeof w.rejected.code === 'string' ? w.rejected.code : null,
        status: typeof w.rejected.status === 'number' ? w.rejected.status : null
      } })
    }
    // Cross-account guard, same rule the flush applies: never replay another account's
    // writes into this session.
    if (w.userId !== userId) continue
    if (_queue.has(key)) continue
    const patch = validPatch(w.patch) ? w.patch : undefined
    if (!w.rejected) _queue.set(key, { collection: w.collection, docId: w.docId, data: w.data ?? null, userId, ...(patch ? { patch } : {}) })
    // Re-apply optimistically so the UI shows the recovered write immediately, exactly as
    // the original enqueue did. Remote rows for these docs are shadowed while queued.
    // A patch is laid on what the cache holds NOW (just hydrated), never the stale whole
    // doc that was current when it was journalled.
    if (patch) cacheSet(w.collection, w.docId, applyHeadPatch(cacheGet<Record<string, unknown>>(w.collection, w.docId), patch))
    else if (w.data == null) cacheDelete(w.collection, w.docId)
    else cacheSet(w.collection, w.docId, w.data)
    if (!w.rejected) touched.add(w.collection)
    replayed++
  }
  if (replayed) {
    writeJournal()
    const refused = rejectedWritesFor()
    _status.value = refused.length ? 'offline' : 'pending'
    _lastError.value = recoveryError(refused)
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
  const key = queueKey(collection, docId)
  return _queue.has(key) || _inFlightWrites.has(key) || rejectedWritesFor(write => queueKey(write.collection, write.docId) === key).length > 0
}

/** A new private embed must not read its head/version before their first
 * upload has been acknowledged, including a batch already in flight. */
export function hasUnacknowledgedWidgetWrites(widgetId: string): boolean {
  const belongs = (write: QueuedWrite) => (['widget', 'state'].includes(write.collection) && write.docId === widgetId)
    || (['widget-version', 'widget-chat', 'widget-data'].includes(write.collection) && write.docId.startsWith(widgetId + ':'))
  return [..._queue.values(), ..._inFlightWrites.values(), ...rejectedWritesFor()].some(belongs)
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
  loadRejectedRecovery()
  _rejectedWrites.delete(ownerKey({ collection, docId, data, userId }))
  if (data == null) cacheDelete(collection, docId)
  else cacheSet(collection, docId, data)
  _queue.set(queueKey(collection, docId), { collection, docId, data, userId })
  _status.value = 'pending'
  _lastError.value = recoveryError(rejectedWritesFor())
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

/** The doc as it reads after `patch`. Pure; never mutates its inputs. */
export function applyHeadPatch(base: Record<string, unknown> | null | undefined, patch: HeadPatch): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base ?? patch.create ?? {}) }
  for (const key of patch.unset) delete out[key]
  Object.assign(out, patch.set)
  return out
}

/** `later` applied after `earlier`, as one patch. */
function mergePatches(earlier: HeadPatch, later: HeadPatch): HeadPatch {
  const set: Record<string, unknown> = { ...earlier.set, ...later.set }
  for (const key of later.unset) delete set[key]
  const unset = new Set([...earlier.unset, ...later.unset])
  for (const key of Object.keys(later.set)) unset.delete(key)
  const create = earlier.create ?? later.create
  return { set, unset: [...unset], ...(create ? { create } : {}) }
}

function validPatch(value: unknown): value is HeadPatch {
  const p = value as HeadPatch | null
  return !!p && typeof p === 'object' && !!p.set && typeof p.set === 'object' && !Array.isArray(p.set) && Array.isArray(p.unset)
}

/**
 * Queue a field-level change to a doc (see HeadPatch). Applies to the cache now, like
 * enqueueDoc. Coalescing with what is already queued for the doc:
 *  - a queued WHOLE write absorbs it (it stays one whole write, so a brand-new widget's head
 *    still goes up as one row);
 *  - a queued tombstone swallows it (a stale edit must not undo a delete);
 *  - a queued patch merges with it.
 */
export function enqueueHeadPatch(collection: DocCollection, docId: string, patch: HeadPatch): void {
  if (_frozen) return
  const userId = uid()
  if (!userId) return
  loadRejectedRecovery()
  const key = queueKey(collection, docId)
  const prev = _queue.get(key)
  if (prev && prev.data == null && !prev.patch) return
  _rejectedWrites.delete(ownerKey({ collection, docId, data: null, userId }))
  const current = cacheGet<Record<string, unknown>>(collection, docId)
  const merged = applyHeadPatch(current, patch)
  cacheSet(collection, docId, merged)
  if (prev && !prev.patch) {
    _queue.set(key, { ...prev, data: applyHeadPatch(prev.data as Record<string, unknown>, patch) })
  } else {
    _queue.set(key, {
      collection, docId, data: merged, userId,
      patch: prev?.patch ? mergePatches(prev.patch, patch) : patch
    })
  }
  _status.value = 'pending'
  _lastError.value = recoveryError(rejectedWritesFor())
  if (JOURNALLED_COLLECTIONS.has(collection)) scheduleJournalWrite()
  scheduleFlush(collection)
}

/**
 * The not-yet-acknowledged PATCH for a doc, when that is all that is pending for it (queued,
 * in flight, or both). The replicator uses it to apply an incoming remote row and then lay the
 * patch back on top, instead of skipping the remote row for as long as any local edit is
 * pending: that skip was how a device kept a stale head forever. Null when a whole write or
 * a refused write is involved: those keep the old "local write shadows the remote row" rule.
 */
export function pendingHeadPatch(collection: DocCollection, docId: string): HeadPatch | null {
  const key = queueKey(collection, docId)
  const queued = _queue.get(key)
  const inFlight = _inFlightWrites.get(key)
  if (rejectedWritesFor(w => queueKey(w.collection, w.docId) === key).length) return null
  if ((queued && !queued.patch) || (inFlight && !inFlight.patch)) return null
  if (inFlight?.patch && queued?.patch) return mergePatches(inFlight.patch, queued.patch)
  return queued?.patch ?? inFlight?.patch ?? null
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
    rearmIfPending()
  })
  return _flushing
}

/**
 * A flush that was already running when a tier timer fired just handed that timer the
 * in-flight promise: the timer is spent, and the flush it joined had cut its snapshot
 * BEFORE the late writes arrived. Nothing re-armed after that, so those writes sat in the
 * queue until some unrelated enqueue happened to start another flush: a burst of writes
 * (seeding ~100 widgets) lost its tail if the app closed first. After EVERY flush, if clean
 * work is still queued, schedule it. 'offline' is excluded on purpose (scheduleRetry owns
 * backoff; re-arming here would spin against a dead network or a missing session).
 */
function rearmIfPending(): void {
  if (_frozen || _queue.size === 0 || _retryTimer || _noSession) return
  const seen = new Set<DocCollection>()
  for (const w of _queue.values()) {
    if (seen.has(w.collection)) continue
    seen.add(w.collection)
    scheduleFlush(w.collection)
  }
}

/**
 * Barrier for callers that must not return before their writes are on the server (bulk
 * installs, the examples pack, mode moves). Unlike one flushOutbox() it keeps going until
 * nothing is queued, because writes enqueued during a flush wait for the next one.
 * Resolves false when a flush failed (offline, refused rows) so the caller can say so
 * instead of claiming success.
 */
export async function flushOutboxUntilEmpty(maxRounds = 200): Promise<boolean> {
  for (let round = 0; round < maxRounds; round++) {
    const ok = await flushOutbox()
    if (_queue.size === 0 && _inFlightWrites.size === 0) return ok && rejectedWritesFor().length === 0
    if (_status.value === 'offline' || _frozen) return false
  }
  return false
}

/** Persist just one widget before taking a private collaboration baseline.
 * Other widgets keep their existing flush tiers and storage choices. */
export async function flushWidgetOutbox(widgetId: string, expectedOwner: string | null = uid()): Promise<boolean> {
  while (_flushing) await _flushing
  if (!expectedOwner || uid() !== expectedOwner) return false
  const belongs = (write: QueuedWrite) => (['widget', 'state'].includes(write.collection) && write.docId === widgetId)
    || (['widget-version', 'widget-chat', 'widget-data'].includes(write.collection) && write.docId.startsWith(widgetId + ':'))
  _flushing = doFlush(belongs, true, expectedOwner).finally(() => { _flushing = null; rearmIfPending() })
  return _flushing
}

async function doFlush(include: (write: QueuedWrite) => boolean = () => true, strict = false, expectedOwner?: string): Promise<boolean> {
  if (_queue.size === 0) {
    const refused = rejectedWritesFor(include, expectedOwner ?? uid())
    _status.value = refused.length ? 'offline' : 'idle'
    _lastError.value = recoveryError(refused)
    return refused.length === 0
  }
  const client = syncClient()
  if (!client) { _noSession = true; return false }
  const live = await liveUid()
  if (expectedOwner && live !== expectedOwner) return false
  if (!live) {
    _noSession = true
    // No recoverable session: skip quietly (sign-out mid-write, throttled refresh).
    // Writes stay queued; a later flush after re-auth delivers or drops them.
    _status.value = 'offline'
    return false
  }

  _noSession = false
  // Snapshot + drain the queue up front so writes enqueued DURING the network call
  // queue fresh behind this flush instead of being lost or double-sent.
  const snapshot = [..._queue.values()].filter(include)
  for (const write of snapshot) _queue.delete(queueKey(write.collection, write.docId))

  // The cross-account guard: drop anything stamped for a different account than the
  // live session (a switch happened between enqueue and flush).
  const own = snapshot.filter((w) => w.userId === live)
  for (const write of own) _inFlightWrites.set(queueKey(write.collection, write.docId), write)

  _status.value = 'flushing'
  const origin = originId()
  // Newer queued writes win over re-queued ones: set() only if the slot is empty.
  const requeue = (writes: QueuedWrite[]) => {
    for (const w of writes) {
      const key = queueKey(w.collection, w.docId)
      _inFlightWrites.delete(key)
      if (!_queue.has(key)) _queue.set(key, w)
    }
  }
  const work: QueuedWrite[][] = []
  for (let i = 0; i < own.length; i += MAX_BATCH_ROWS) work.push(own.slice(i, i + MAX_BATCH_ROWS))
  const rejected: { write: QueuedWrite; error: UpsertError }[] = []
  let timedOut = false
  let landedOne = false

  while (work.length) {
    const batch = work.shift()!
    const error = await upsertBatch(client, live, origin, batch)
    if (!error) {
      for (const write of batch) _inFlightWrites.delete(queueKey(write.collection, write.docId))
      landedOne = true
      continue
    }
    let kind = classifyUpsertError(error)
    // A server error right after the server accepted another batch is about THIS batch
    // (too big or too slow for the gateway), not an outage: handle it like a timeout.
    if (kind === 'retry' && landedOne && (error.status ?? 0) >= 500) kind = 'timeout'
    if (kind === 'retry') {
      // The network, the session or the server is down, not the data: re-queue THIS and
      // all later batches and back off.
      requeue([batch, ...work].flat())
      _lastError.value = error.message
      _status.value = 'offline'
      // The re-queued batch is unflushed again — keep the journal honest about it.
      writeJournal()
      scheduleRetry()
      return false
    }
    // The server refused something IN this batch. Retrying the same batch fails the same
    // way forever, and every write queued behind it fails with it: that is how one bad row
    // kept a device from syncing anything for days. Split the batch until the refusal is
    // pinned to single rows, and let everything else through.
    if (batch.length > 1) {
      const mid = Math.ceil(batch.length / 2)
      work.unshift(batch.slice(0, mid), batch.slice(mid))
    } else if (kind === 'timeout') {
      // A single row the database ran out of time on may fit on a quieter attempt: keep
      // it queued for the retry below, but never in front of the writes after it.
      requeue(batch)
      timedOut = true
    } else {
      const write = batch[0]!, key = queueKey(write.collection, write.docId)
      _inFlightWrites.delete(key)
      // A later explicit edit of this owner's row already superseded this
      // refused payload. Foreign rows with the same id never supersede it.
      if (_queue.get(key)?.userId !== write.userId) _rejectedWrites.set(ownerKey(write), { ...write, rejected: {
        message: error.message.slice(0, 300), code: error.code ?? null, status: error.status ?? null
      } })
      rejected.push({ write, error })
    }
  }

  if (rejected.length) reportRejected(rejected)
  if (timedOut) scheduleRetry()
  else _retryAttempt = 0
  const refused = rejectedWritesFor(() => true, live)
  _lastError.value = recoveryError(refused)
  _status.value = refused.length ? 'offline' : _queue.size ? 'pending' : 'idle'
  // Successful rows leave the journal. Refused payloads remain terminal; newer
  // queued edits and retryable failures keep their ordinary journal slots.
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
  return ![..._queue.values()].some(include) && rejectedWritesFor(include, live).length === 0 && (!strict || rejected.length === 0)
}

// ---------------------------------------------------------------------------------
// One upsert, and what its failure means.
// ---------------------------------------------------------------------------------

interface UpsertError {
  message: string
  code?: string | null
  status?: number | null
}

async function upsertBatch(
  client: NonNullable<ReturnType<typeof syncClient>>,
  live: string,
  origin: string,
  batch: QueuedWrite[]
): Promise<UpsertError | null> {
  const toRow = (w: QueuedWrite) => ({
    user_id: live,
    collection: w.collection,
    doc_id: w.docId,
    data: w.data == null ? null : pgSafe(w.data),
    deleted: w.data == null,
    origin
  })
  // Whole writes first (one atomic statement), then the field patches: a brand-new widget's
  // head and any patch queued behind it must land in that order.
  const wholes = batch.filter((w) => !w.patch)
  const patches = batch.filter((w) => w.patch)
  try {
    if (wholes.length) {
      const { error, status } = await client
        .from('user_docs')
        .upsert(wholes.map(toRow), { onConflict: 'user_id,collection,doc_id' })
      if (error) return { message: error.message, code: error.code, status }
    }
    for (const w of patches) {
      const patch = w.patch!
      if (!_patchRpcMissing) {
        const { error, status } = await client.rpc('patch_user_doc', {
          p_collection: w.collection,
          p_doc_id: w.docId,
          p_set: pgSafe(patch.set),
          p_unset: patch.unset,
          p_origin: origin,
          p_create: patch.create ? pgSafe(patch.create) : null
        })
        if (!error) continue
        // The function is not on this database yet (client deployed before the migration):
        // fall back to the old whole-row write for the rest of the session rather than leave
        // the edit queued forever.
        if (!(error.code === 'PGRST202' || status === 404)) return { message: error.message, code: error.code, status }
        _patchRpcMissing = true
      }
      if (w.data == null) continue
      const { error, status } = await client
        .from('user_docs')
        .upsert([toRow(w)], { onConflict: 'user_id,collection,doc_id' })
      if (error) return { message: error.message, code: error.code, status }
    }
    return null
  } catch (e) {
    // postgrest-js returns errors rather than throwing; a throw here comes from somewhere
    // stranger (a custom fetch), so treat it like the network being away.
    return { message: e instanceof Error ? e.message : String(e), status: 0 }
  }
}

/**
 * - `retry`: nothing is wrong with the rows (no network, an expired or step-up-pending
 *   session, rate limits, a gateway or server outage). Back off and resend everything.
 * - `reject`: the server refused the CONTENT: bad JSON text, a constraint, a size limit,
 *   a malformed request. Sending the same rows again fails the same way.
 * - `timeout`: the database ran out of time; smaller batches usually fit.
 *
 * Anything unrecognised is `retry`, which is the old behaviour: never drop a write on a
 * guess.
 */
export function classifyUpsertError(error: UpsertError): 'retry' | 'reject' | 'timeout' {
  const code = error.code ?? ''
  if (code === '57014') return 'timeout'
  // 22: data exception (invalid json, untranslatable character, value too long)
  // 23: integrity constraint · 54: program limit exceeded (row or jsonb too large)
  if (/^(22|23|54)/.test(code)) return 'reject'
  // PGRST1xx: the request itself is malformed (body, columns, conflict target).
  if (/^PGRST1/.test(code)) return 'reject'
  const status = error.status ?? 0
  if (status === 400 || status === 409 || status === 413 || status === 422) return 'reject'
  // A body JSON.stringify could not serialize surfaces as a network error (status 0).
  if (status === 0 && /circular structure|cyclic object/i.test(error.message)) return 'reject'
  return 'retry'
}

const REJECTED_LOG_KEY = 'nexow-sync-rejected' // 'nexow-sync-' prefix: kept out of backups
const REJECTED_LOG_MAX = 20

/** The device keeps its own copy of a refused write (the cache was updated at enqueue);
 *  only the cloud copy is missing. Say so loudly, and keep a small on-device record of
 *  WHICH doc and WHY, since a refused write is otherwise invisible. */
function reportRejected(rejected: { write: QueuedWrite; error: UpsertError }[]): void {
  const entries = rejected.map(({ write, error }) => ({
    collection: write.collection,
    docId: write.docId,
    code: error.code ?? null,
    status: error.status ?? null,
    message: error.message.slice(0, 300),
    at: new Date().toISOString()
  }))
  for (const e of entries) {
    console.error(`[outbox] the server refused ${e.collection}/${e.docId}; it stays on this device only:`, e.code ?? e.status, e.message)
  }
  if (typeof localStorage === 'undefined') return
  try {
    const prior = JSON.parse(localStorage.getItem(REJECTED_LOG_KEY) ?? '[]') as unknown[]
    const next = [...(Array.isArray(prior) ? prior : []), ...entries].slice(-REJECTED_LOG_MAX)
    localStorage.setItem(REJECTED_LOG_KEY, JSON.stringify(next))
  } catch {
    // diagnostics only
  }
}

function rejectedSummary(rejected: { write: QueuedWrite; error: UpsertError }[]): string {
  const first = rejected[0]!
  const more = rejected.length > 1 ? ` (+${rejected.length - 1} more)` : ''
  return `Could not save ${first.write.collection} ${first.write.docId}${more}: ${first.error.message}`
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
  loadRejectedRecovery()
  _queue.clear()
  _inFlightWrites.clear()
  clearTimers()
  _retryAttempt = 0
  const refused = rejectedWritesFor()
  _status.value = refused.length ? 'offline' : 'idle'
  _lastError.value = recoveryError(refused)
  // Ordinary teardown drops queued work but retains refused payloads for the
  // same owner after reauthentication, including other accounts' recovery rows.
  writeJournal()
}

/** Test hook: reset module state (queue, timers, ids) between cases. */
export function __resetOutbox(): void {
  _recoveryLoaded = true
  _rejectedWrites.clear()
  clearOutbox()
  _tabId = null
  _deviceId = null
  _flushing = null
  _journalDirty = false
  _noSession = false
  _patchRpcMissing = false
  _overflowUsed = false
  _journalHealth.value = 'ok'
  _frozen = false
  _flushListeners.clear()
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(JOURNAL_KEY) } catch { /* ignore */ }
  }
  _recoveryLoaded = false
}
