// ON-DEMAND RESIDENCY of a widget's child docs — what keeps the tab's memory bounded by
// what is OPEN, not by what the account has ever stored.
//
// The boot used to pull every `widget-version`, `widget-chat` and `widget-data` doc of the
// account into the in-memory cache. That is O(account) memory, and it is what killed the
// tab ("Aw, Snap") once an account grew past a few hundred MB. Now the boot pulls only the
// small collections (heads, layout, settings…) and a widget's children are fetched the
// first time anything reads or writes that widget (`ensureResident`), through the prefix
// index behind `user_docs_by_prefix` — one bounded request per widget, no `in.(…)` id list
// (the reason an earlier attempt to defer these failed: see DEFERRED_HYDRATION_COLLECTIONS).
//
// Resident widgets are kept under a byte budget: the least recently used ones are dropped
// from the cache again (never one with an unflushed local write, never one used in the last
// few seconds). A dropped widget is simply fetched again the next time it is touched.
//
// Only the account's cloud cache is ever "lazy". Privacy mode, tests and every other cache
// user see `lazyActive() === false` and behave exactly as before.
//
// A leaf module: the cache, the outbox's pending-write probe and the Supabase session —
// nothing that reaches the rest of the client graph.

import type { DocCollection } from '~/sync/docTypes'
import { widgetChildId, widgetIdOfChild } from '~/sync/docTypes'
import { cacheChildEntries, cacheDelete, cacheHas, cacheSet, onCacheCleared } from '~/sync/cache'
import { hasPendingWrite } from '~/sync/outbox'
import { liveUid, syncClient } from '~/sync/session'

/** The collections that load per widget instead of at boot. */
export const LAZY_CHILD_COLLECTIONS: readonly DocCollection[] = ['widget-version', 'widget-chat', 'widget-data']

/** Cached payload (JSON chars, ~bytes) kept resident before the oldest widgets are dropped. */
export const RESIDENT_BUDGET_CHARS = 48_000_000
/** A widget touched this recently is never dropped: a caller may be between its
 *  `await ensureResident()` and the synchronous read that follows it. */
const EVICT_GRACE_MS = 15_000
const PAGE = 1000
const ATTEMPTS = 3

interface Entry {
  chars: number
  lastUsed: number
}

let _active = false
const _resident = new Map<string, Entry>()
const _loading = new Map<string, { promise: Promise<void>; removed: Set<string> }>()
/** >0 suspends eviction (an export or a bundle that must hold everything at once). */
let _unbounded = 0
let _budget = RESIDENT_BUDGET_CHARS

export function isLazyCollection(collection: DocCollection): boolean {
  return LAZY_CHILD_COLLECTIONS.includes(collection)
}

/** The replicator turns this on once a boot has left the child collections out of the cache. */
export function setLazyResidency(on: boolean): void {
  _active = on
  if (!on) resetResidency()
}

export function lazyActive(): boolean {
  return _active
}

export function resetResidency(): void {
  _resident.clear()
  _loading.clear()
}
onCacheCleared(resetResidency)

export function isResident(widgetId: string): boolean {
  return _resident.has(widgetId)
}

/**
 * What the live feed does with a row of a lazy collection: `false` = ignore it (that
 * widget is not in memory, and will be read fresh from the server when it is opened).
 * A row for a widget whose load is in flight is applied, and a tombstone is remembered so
 * the stale live copy the load may still be carrying does not resurrect it.
 */
export function shouldApplyLazyRow(collection: DocCollection, docId: string, deleted: boolean): boolean {
  if (!_active || !isLazyCollection(collection)) return true
  const owner = widgetIdOfChild(docId)
  if (!owner) return true
  const loading = _loading.get(owner)
  if (loading) {
    if (deleted) loading.removed.add(`${collection}\0${docId}`)
    return true
  }
  return _resident.has(owner)
}

interface Row {
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
}

async function fetchChildren(widgetId: string, collection: DocCollection, uid: string): Promise<Row[]> {
  const client = syncClient()
  if (!client) throw new Error('supabase client unavailable')
  const rows: Row[] = []
  let after: string | null = null
  for (;;) {
    let page: Row[] | null = null
    for (let attempt = 0; attempt < ATTEMPTS && !page; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 400 * attempt))
      const { data, error } = (await client.rpc('user_docs_by_prefix', {
        p_user: uid,
        p_collection: collection,
        p_prefix: widgetChildId(widgetId, ''),
        p_after: after ?? undefined,
        p_limit: PAGE,
        p_live_only: true
      })) as { data: Row[] | null; error: unknown }
      if (!error && Array.isArray(data)) page = data
    }
    // A failed page fails the whole load: a partial widget (a missing version) must never
    // be mistaken for a complete one.
    if (!page) throw new Error(`could not load ${collection} of ${widgetId}`)
    // Ends on an EMPTY page, never a short one: the server may cap a response under the page size.
    if (!page.length) return rows
    rows.push(...page)
    const next: string = page[page.length - 1]!.doc_id
    if (next === after) return rows
    after = next
  }
}

async function load(widgetId: string, removed: Set<string>): Promise<void> {
  const uid = await liveUid()
  if (!uid) throw new Error('no live session')
  const perCollection = await Promise.all(LAZY_CHILD_COLLECTIONS.map((c) => fetchChildren(widgetId, c, uid)))
  let chars = 0
  for (const rows of perCollection) {
    for (const row of rows) {
      const c = row.collection as DocCollection
      // A doc already in the cache is newer than this read (a local write, or a live-feed
      // row that landed while the load was in flight) — keep it. A doc deleted meanwhile stays deleted.
      if (row.deleted || cacheHas(c, row.doc_id) || removed.has(`${c}\0${row.doc_id}`)) continue
      cacheSet(c, row.doc_id, row.data)
      chars += JSON.stringify(row.data).length
    }
  }
  _resident.set(widgetId, { chars, lastUsed: Date.now() })
}

/**
 * Make a widget's versions, chat and data readable from the cache. Resolves immediately when
 * they already are (or when residency is not lazy). Rejects when the server could not be
 * reached — callers surface that on the WIDGET; it must never be swallowed into an empty one.
 */
export async function ensureResident(widgetId: string): Promise<void> {
  if (!_active || !widgetId) return
  const have = _resident.get(widgetId)
  if (have) {
    have.lastUsed = Date.now()
    return
  }
  let pending = _loading.get(widgetId)
  if (!pending) {
    const removed = new Set<string>()
    const promise = load(widgetId, removed).finally(() => {
      _loading.delete(widgetId)
    })
    pending = { promise, removed }
    _loading.set(widgetId, pending)
  }
  await pending.promise
  const entry = _resident.get(widgetId)
  if (entry) entry.lastUsed = Date.now()
  evictOverBudget(widgetId)
}

/** ensureResident for several widgets, a few at a time. Holds eviction off for the whole
 *  set and returns the release — for a caller that needs them all in memory at once. */
export async function ensureAllResident(widgetIds: readonly string[]): Promise<() => void> {
  _unbounded++
  let released = false
  const release = () => {
    if (released) return
    released = true
    _unbounded--
    evictOverBudget('')
  }
  try {
    const queue = [...widgetIds]
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) await ensureResident(id)
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  } catch (err) {
    release()
    throw err
  }
  return release
}

function pendingOn(widgetId: string): boolean {
  for (const c of LAZY_CHILD_COLLECTIONS) {
    for (const [docId] of cacheChildEntries(c, widgetId)) if (hasPendingWrite(c, docId)) return true
  }
  return false
}

function dropFromCache(widgetId: string): void {
  for (const c of LAZY_CHILD_COLLECTIONS) {
    for (const [docId] of cacheChildEntries(c, widgetId)) cacheDelete(c, docId)
  }
  _resident.delete(widgetId)
}

function evictOverBudget(keep: string): void {
  if (_unbounded > 0) return
  let total = 0
  for (const e of _resident.values()) total += e.chars
  if (total <= _budget) return
  const now = Date.now()
  const oldestFirst = [..._resident.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  for (const [id, e] of oldestFirst) {
    if (total <= _budget) break
    if (id === keep || _loading.has(id) || now - e.lastUsed < EVICT_GRACE_MS || pendingOn(id)) continue
    dropFromCache(id)
    total -= e.chars
  }
}

/** A widget was written locally (or created): it holds docs the server may not have yet, so
 *  count its new bytes toward the budget. Cheap and optional — the next load recomputes. */
export function touchResident(widgetId: string, addedChars = 0): void {
  const e = _resident.get(widgetId)
  if (!e) return
  e.lastUsed = Date.now()
  e.chars += addedChars
}

/** A widget that did not exist before this device created it has nothing to fetch: it is
 *  resident the moment its first doc is written. */
export function markResident(widgetId: string): void {
  if (_active && !_resident.has(widgetId)) _resident.set(widgetId, { chars: 0, lastUsed: Date.now() })
}

/** Test hook. */
export function __setResidentBudget(chars: number): void {
  _budget = chars
}
