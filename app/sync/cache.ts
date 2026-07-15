// The cloud driver's in-memory working set: every live (non-tombstoned) doc of the
// signed-in account, keyed collection → docId → payload. Hydrated in full by the
// replicator on boot/switch, mutated optimistically by the outbox on local writes,
// and patched by the realtime feed on remote ones. In cloud mode this Map plays the
// role IndexedDB plays in privacy mode — reads are synchronous-fast and never touch
// the network.
//
// Plain module, no I/O, no Vue: reactivity stays in the stores that consume the
// seam (they already re-read after a broadcastStoreChange ping).

import type { DocCollection, DocRow } from '~/sync/docTypes'

const _docs = new Map<DocCollection, Map<string, unknown>>()
/** updatedAt of the newest row ever applied (ISO) — the catch-up watermark. */
let _watermark = ''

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

export function cacheHas(collection: DocCollection, docId: string): boolean {
  return _docs.get(collection)?.has(docId) ?? false
}

export function cacheSet(collection: DocCollection, docId: string, data: unknown): void {
  bucket(collection).set(docId, data)
}

export function cacheDelete(collection: DocCollection, docId: string): void {
  _docs.get(collection)?.delete(docId)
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
  _docs.clear()
  _watermark = ''
  for (const row of rows) cacheApplyRow(row)
}

/** Drop everything (logout wipe / teardown). */
export function cacheClear(): void {
  _docs.clear()
  _watermark = ''
}

export function watermark(): string {
  return _watermark
}

export function advanceWatermark(updatedAt: string): void {
  if (updatedAt && updatedAt > _watermark) _watermark = updatedAt
}

/** Test hook: reset module state between cases. */
export function __resetDocCache(): void {
  cacheClear()
}
