// The in-memory working set for live shared screens — one bucket per session.
//
// SEPARATE FROM ~/sync/cache ON PURPOSE, and this is the single most important
// structural decision in the projection layer.
//
// The account cache is what `getAllWidgetIds()` enumerates, what `exportWidgetDb`
// dumps into a backup, and what `recoverOrphanWidgets` sweeps — and that sweep
// DELETES every record the current layout doesn't list. If a guest's view of
// someone else's widgets landed in the account cache, the first Library open
// would classify all of them as orphans of a layout that never mentions them,
// archive them, and tombstone them back to the owner. Keeping the two stores
// apart makes that impossible rather than merely guarded against.
//
// The same separation is why a guest leaving a session leaves nothing behind:
// dropping the bucket is the whole cleanup.

import type { CollabCollection, CollabDoc } from '~/sync/collabTypes'

type Bucket = Map<CollabCollection, Map<string, unknown>>

interface SessionCache {
  docs: Bucket
  /** Newest `updated_at` applied, ISO, as the gap-recovery watermark. */
  watermark: string
  /** A full hydration has completed; before that, absence means "not loaded yet"
   *  rather than "deleted", and nothing may act on it. */
  hydrated: boolean
}

const _sessions = new Map<string, SessionCache>()

function sessionOf(sessionId: string): SessionCache {
  let entry = _sessions.get(sessionId)
  if (!entry) {
    entry = { docs: new Map(), watermark: '', hydrated: false }
    _sessions.set(sessionId, entry)
  }
  return entry
}

function bucketOf(sessionId: string, collection: CollabCollection): Map<string, unknown> {
  const session = sessionOf(sessionId)
  let bucket = session.docs.get(collection)
  if (!bucket) {
    bucket = new Map()
    session.docs.set(collection, bucket)
  }
  return bucket
}

export function collabGet<T = unknown>(
  sessionId: string,
  collection: CollabCollection,
  docId: string
): T | undefined {
  return _sessions.get(sessionId)?.docs.get(collection)?.get(docId) as T | undefined
}

export function collabEntries<T = unknown>(
  sessionId: string,
  collection: CollabCollection
): [string, T][] {
  return [...(_sessions.get(sessionId)?.docs.get(collection)?.entries() ?? [])] as [string, T][]
}

export function collabSet(
  sessionId: string,
  collection: CollabCollection,
  docId: string,
  data: unknown
): void {
  bucketOf(sessionId, collection).set(docId, data)
}

export function collabDelete(sessionId: string, collection: CollabCollection, docId: string): void {
  _sessions.get(sessionId)?.docs.get(collection)?.delete(docId)
}

/**
 * Apply a row from the feed.
 *
 * Tombstones (`deleted`) REMOVE the doc rather than storing a null: every reader
 * treats absence as "gone", and a stored null would have to be special-cased in
 * each of them.
 */
export function collabApplyRow(sessionId: string, row: CollabDoc & { updatedAt?: string }): void {
  if (row.deleted || row.data == null) collabDelete(sessionId, row.collection, row.docId)
  else collabSet(sessionId, row.collection, row.docId, row.data)
  if (row.updatedAt) advanceWatermark(sessionId, row.updatedAt)
}

/**
 * Move the watermark forward.
 *
 * Timestamps arrive in two shapes — PostgREST uses a `T` separator, raw
 * postgres_changes payloads use a space — so both are normalized before being
 * compared as strings. (The replicator learned this the hard way.)
 */
export function advanceWatermark(sessionId: string, stamp: string): void {
  const normalized = normalizeStamp(stamp)
  const session = sessionOf(sessionId)
  if (normalized > session.watermark) session.watermark = normalized
}

export function collabWatermark(sessionId: string): string {
  return _sessions.get(sessionId)?.watermark ?? ''
}

function normalizeStamp(stamp: string): string {
  const iso = stamp.includes('T') ? stamp : stamp.replace(' ', 'T')
  return iso.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`
}

/** Replace everything for one session — the end of a full hydration. */
export function collabReplaceAll(sessionId: string, rows: (CollabDoc & { updatedAt?: string })[]): void {
  const session = sessionOf(sessionId)
  session.docs = new Map()
  for (const row of rows) collabApplyRow(sessionId, row)
  session.hydrated = true
}

export function collabHydrated(sessionId: string): boolean {
  return _sessions.get(sessionId)?.hydrated === true
}

/** Every widget id this session's projection knows about. Used by the routing
 *  map and by the owner's mirror. */
export function collabWidgetIds(sessionId: string): string[] {
  return collabEntries(sessionId, 'widget').map(([docId]) => docId)
}

/** Forget a session entirely. For a guest this IS the cleanup: nothing of a
 *  shared screen ever entered their own store. */
export function collabDropSession(sessionId: string): void {
  _sessions.delete(sessionId)
}

export function collabActiveSessions(): string[] {
  return [..._sessions.keys()]
}

/** Test/teardown hook. */
export function __resetCollabCache(): void {
  _sessions.clear()
}
