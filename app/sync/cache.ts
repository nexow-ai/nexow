// The cloud driver's in-memory working set: every live (non-tombstoned) doc of the
// signed-in account, keyed collection → docId → payload. Hydrated in full by the
// replicator on boot/switch, mutated optimistically by the outbox on local writes,
// and patched by the realtime feed on remote ones. In cloud mode this Map plays the
// role IndexedDB plays in privacy mode — reads are synchronous-fast and never touch
// the network.
//
// Plain module, no I/O, no Vue: reactivity stays in the stores that consume the
// seam (they already re-read after a broadcastStoreChange ping).

import { widgetIdOfChild, type DocCollection, type DocRow } from '~/sync/docTypes'

const _docs = new Map<DocCollection, Map<string, unknown>>()
/** updatedAt of the newest row ever applied (ISO) — the catch-up watermark. */
let _watermark = ''

/**
 * OWNER INDEX for the widget child collections.
 *
 * `widget-version` and `widget-chat` are append-only and unbounded in practice (see
 * pruneVersions — the 50-cap almost never fires because every commit extends the
 * active parent chain). An account that has been used for a while holds thousands of
 * them in ONE bucket.
 *
 * The codec's `childEntries` used to answer "this widget's children" by materializing
 * the whole bucket (`[...map.entries()]`) and prefix-filtering it. That is O(all
 * children) per call — and it is called on EVERY widget mount (loadCode →
 * getActiveVersion → assembleRecord reads both buckets), so a screen of N widgets did
 * O(N × total children) work plus N array allocations of everything the account has
 * ever generated, on the main thread, during boot.
 *
 * This index makes it O(that widget's children). It is maintained in the three places
 * a bucket changes (set / delete / replace-all) and is only built for the child
 * collections — every other collection is flat and small.
 */
const CHILD_COLLECTIONS: readonly DocCollection[] = ['widget-version', 'widget-chat', 'widget-data']
const _childIndex = new Map<DocCollection, Map<string, Set<string>>>()

function isChildCollection(collection: DocCollection): boolean {
  return CHILD_COLLECTIONS.includes(collection)
}

function indexBucket(collection: DocCollection): Map<string, Set<string>> {
  let b = _childIndex.get(collection)
  if (!b) {
    b = new Map()
    _childIndex.set(collection, b)
  }
  return b
}

function indexAdd(collection: DocCollection, docId: string): void {
  if (!isChildCollection(collection)) return
  const owner = widgetIdOfChild(docId)
  if (!owner) return
  const b = indexBucket(collection)
  let ids = b.get(owner)
  if (!ids) {
    ids = new Set()
    b.set(owner, ids)
  }
  ids.add(docId)
}

function indexRemove(collection: DocCollection, docId: string): void {
  if (!isChildCollection(collection)) return
  const owner = widgetIdOfChild(docId)
  if (!owner) return
  const ids = _childIndex.get(collection)?.get(owner)
  if (!ids) return
  ids.delete(docId)
  if (!ids.size) _childIndex.get(collection)?.delete(owner)
}

/**
 * Mutation observer — the hook the device snapshot (~/sync/bootSnapshot) hangs off.
 * A leaf-module seam rather than an import: the snapshot needs every cache change, and
 * this file must stay free of I/O and of edges into the rest of ~/sync.
 */
export interface CacheObserver {
  set(collection: DocCollection, docId: string, data: unknown): void
  remove(collection: DocCollection, docId: string): void
  /** The whole working set was replaced or dropped. */
  reset(): void
}
let _observer: CacheObserver | null = null
/** Called whenever the whole working set is replaced or dropped — the lazy-residency
 *  bookkeeping (~/sync/residency) forgets which widgets it had loaded. */
let _onCleared: (() => void) | null = null
export function onCacheCleared(fn: () => void): void {
  _onCleared = fn
}
let _silenced = false
export function setCacheObserver(o: CacheObserver | null): void {
  _observer = o
}

function bucket(collection: DocCollection): Map<string, unknown> {
  let b = _docs.get(collection)
  if (!b) {
    b = new Map()
    _docs.set(collection, b)
  }
  return b
}

export function cacheGet<T = unknown>(collection: DocCollection, docId: string): T | undefined {
  return _docs.get(collection)?.get(docId) as T | undefined
}

export function cacheGetAll<T = unknown>(collection: DocCollection): T[] {
  return [...(_docs.get(collection)?.values() ?? [])] as T[]
}

export function cacheEntries<T = unknown>(collection: DocCollection): [string, T][] {
  return [...(_docs.get(collection)?.entries() ?? [])] as [string, T][]
}

/**
 * The entries of ONE widget's children in `collection`, without touching the rest of
 * the bucket. Falls back to a scan for collections that carry no owner index, so a
 * caller never has to know which collections are indexed.
 */
export function cacheChildEntries<T = unknown>(
  collection: DocCollection,
  widgetId: string
): [string, T][] {
  const b = _docs.get(collection)
  if (!b) return []
  const ids = _childIndex.get(collection)?.get(widgetId)
  if (!ids) {
    if (isChildCollection(collection)) return []
    const prefix = `${widgetId}:`
    const out: [string, T][] = []
    for (const [docId, data] of b) if (docId.startsWith(prefix)) out.push([docId, data as T])
    return out
  }
  const out: [string, T][] = []
  for (const docId of ids) {
    const data = b.get(docId)
    if (data !== undefined) out.push([docId, data as T])
  }
  return out
}

/** Every widget id that owns at least one doc in a child collection — O(owners),
 *  where the naive form is O(all children). */
export function cacheChildOwners(collection: DocCollection): string[] {
  return [...(_childIndex.get(collection)?.keys() ?? [])]
}

export function cacheHas(collection: DocCollection, docId: string): boolean {
  return _docs.get(collection)?.has(docId) ?? false
}

export function cacheSet(collection: DocCollection, docId: string, data: unknown): void {
  bucket(collection).set(docId, data)
  indexAdd(collection, docId)
  if (!_silenced) _observer?.set(collection, docId, data)
}

export function cacheDelete(collection: DocCollection, docId: string): void {
  _docs.get(collection)?.delete(docId)
  indexRemove(collection, docId)
  if (!_silenced) _observer?.remove(collection, docId)
}

/** Apply one replicated row (hydration or realtime): tombstones delete, live rows
 *  set; the watermark advances to the newest updatedAt seen. */
export function cacheApplyRow(row: DocRow): void {
  if (row.deleted) cacheDelete(row.collection, row.docId)
  else cacheSet(row.collection, row.docId, row.data)
  advanceWatermark(row.updatedAt)
}

/** Clean-replace the whole working set (boot hydration / account switch). */
export function cacheReplaceAll(rows: DocRow[]): void {
  _onCleared?.()
  _docs.clear()
  _childIndex.clear()
  _watermark = ''
  _observer?.reset()
  for (const row of rows) cacheApplyRow(row)
}

/**
 * Seed the working set from the device snapshot. Silent: these docs came FROM the
 * snapshot, so echoing them back to the observer would rewrite the whole database to
 * learn nothing. The watermark is the snapshot's, so the delta pull that follows asks
 * only for what changed since it was cut.
 */
export function cacheLoadSnapshot(entries: [DocCollection, string, unknown][], mark: string): void {
  _onCleared?.()
  _docs.clear()
  _childIndex.clear()
  _watermark = ''
  _silenced = true
  try {
    for (const [collection, docId, data] of entries) cacheSet(collection, docId, data)
  } finally {
    _silenced = false
  }
  advanceWatermark(mark)
}

/** Drop everything (logout wipe / teardown). */
export function cacheClear(): void {
  _onCleared?.()
  _docs.clear()
  _childIndex.clear()
  _watermark = ''
}

export function watermark(): string {
  return _watermark
}

/**
 * Normalize a server timestamp to ISO-8601 before it is compared or stored.
 *
 * The watermark is fed from TWO sources with different serializations, and compared as a
 * plain string:
 *   * PostgREST rows          → `2026-07-26T14:00:00.123+00:00`  (ISO, 'T' separator)
 *   * raw postgres_changes    → `2026-07-26 14:00:00.123+00`     (WAL text, SPACE separator)
 *
 * `' '` (0x20) sorts BELOW `'T'` (0x54), so a realtime-sourced stamp could never advance the
 * watermark above a PostgREST-sourced one for the same instant. That made the replicator's
 * own-origin echo-suppression fast path effectively inert: this tab's own writes never moved
 * the watermark, so every subsequent foreign event re-pulled all of them — full payloads —
 * only to discard them as no-ops. It also meant `skewedSince` was doing `Date.parse` on a
 * non-ISO string and relying on lenient V8 parsing.
 *
 * Unparseable input is passed through unchanged rather than dropped: a watermark we cannot
 * interpret is still better than losing our place in the feed.
 *
 * Precision note: Postgres keeps microseconds and toISOString() keeps milliseconds, so a
 * normalized stamp can be marginally BEHIND the row it came from. That errs in the safe
 * direction — the next delta pull re-reads that row and applyRemoteRows no-ops it — whereas
 * rounding up could skip a row entirely.
 */
function normalizeStamp(updatedAt: string): string {
  const t = Date.parse(updatedAt)
  return Number.isFinite(t) ? new Date(t).toISOString() : updatedAt
}

export function advanceWatermark(updatedAt: string): void {
  if (!updatedAt) return
  const next = normalizeStamp(updatedAt)
  if (next > _watermark) _watermark = next
}

/** Test hook: reset module state between cases. */
export function __resetDocCache(): void {
  cacheClear()
}
