// Change signals over a single BroadcastChannel — cross-tab AND same-tab.
//
// Stores whose reactive state is derived from IndexedDB can't observe another tab's
// writes (IndexedDB fires no cross-tab change event, and each tab holds its own Vue
// state). After a LOCAL mutation a store publishes a lightweight "this store
// changed" ping; other tabs reload the affected store from IndexedDB. The semantics
// are reload / last-writer-wins — NOT a conflict merge (that stays a separate, much
// larger effort per SCALABILITY_BACKLOG #40). The workspaces blob is handled
// separately by a `storage` listener since it lives in localStorage.
//
// The SAME ping also fans out to same-tab subscribers (onLocalStoreChange) — a
// BroadcastChannel never self-delivers, so the posting tab needs this to react to
// its own edits (the realtime cloud-push scheduler in useSync uses it).
//
// Cross-tab delivery is gated on the "Realtime sync" preference (default ON): with it
// off, peers stop live-updating until an explicit Save/refresh. Same-tab local fan-out
// always runs so the Save button can reflect edits in real time even in manual mode.
// A BroadcastChannel never delivers a message back to the instance that posted it, so a
// single module-level channel is loop-free within one tab: the posting tab's own
// cross-tab subscriber never re-fires.

import { realtimeSyncEnabled } from '~/sync/realtimePref'

export type CrossTabStore = 'links' | 'attachments' | 'library' | 'widgets' | 'groups' | 'screen-lib' | 'workspace-lib'

type CrossTabMessage = { store: CrossTabStore; id?: string }

let _channel: BroadcastChannel | null = null
// Same-tab subscribers (the realtime push scheduler). Fired on THIS tab's own signals.
const _localSubs = new Set<() => void>()
// Per-store subscribers, ALSO reachable same-tab: a BroadcastChannel never delivers
// to its poster, but the cloud replicator applies REMOTE changes inside this tab and
// must reach this tab's own store reload handlers (emitStoreChangeLocally below).
const _storeSubs = new Map<CrossTabStore, Set<(id?: string) => void>>()

function channel(): BroadcastChannel | null {
  if (!import.meta.client || typeof BroadcastChannel === 'undefined') return null
  if (!_channel) _channel = new BroadcastChannel('nexow-crosstab')
  return _channel
}

function fanOutLocal(): void {
  for (const cb of _localSubs) cb()
}

/** Tell other tabs that a store changed locally, and fan out to same-tab subscribers.
 *  Pass `id` for id-keyed stores (e.g. the `widgets` store) so a receiver can reload
 *  only the affected item — a whole-store reload leaves `id` undefined. Cross-tab post
 *  is skipped when Realtime sync is off; same-tab fan-out always runs. */
export function broadcastStoreChange(store: CrossTabStore, id?: string): void {
  if (realtimeSyncEnabled()) channel()?.postMessage({ store, id })
  fanOutLocal()
}

/** Signal a local syncable change NOT carried on this channel (e.g. the
 *  workspaces/layout blob, which reaches other tabs via a storage event). Always fans
 *  out to same-tab subscribers. */
export function notifyLocalChange(): void {
  fanOutLocal()
}

/** Run `cb` when ANOTHER tab reports the given store changed. The reporting item's
 *  `id` (if any) is passed through so per-item receivers can filter. Suppressed while
 *  Realtime sync is off. Returns an unsubscribe. */
export function onStoreChange(store: CrossTabStore, cb: (id?: string) => void): () => void {
  let subs = _storeSubs.get(store)
  if (!subs) {
    subs = new Set()
    _storeSubs.set(store, subs)
  }
  subs.add(cb)
  const ch = channel()
  if (!ch) return () => subs.delete(cb)
  const handler = (e: MessageEvent) => {
    if (!realtimeSyncEnabled()) return
    const msg = e.data as CrossTabMessage | null
    if (msg?.store === store) cb(msg.id)
  }
  ch.addEventListener('message', handler)
  return () => {
    subs.delete(cb)
    ch.removeEventListener('message', handler)
  }
}

/** Deliver a store-change signal to THIS tab's onStoreChange subscribers — used by the
 *  cloud replicator after applying a REMOTE change (each tab receives its own realtime
 *  event, so nothing is posted cross-tab; the poster-excluded BroadcastChannel would
 *  otherwise leave the applying tab itself blind to the change). */
export function emitStoreChangeLocally(store: CrossTabStore, id?: string): void {
  for (const cb of _storeSubs.get(store) ?? []) cb(id)
}

/** Subscribe to THIS tab's own change signals (BroadcastChannel doesn't self-deliver),
 *  so same-tab side effects — e.g. the realtime cloud-push scheduler — can react to any
 *  edit without each mutation site knowing about them. Returns an unsubscribe. */
export function onLocalStoreChange(cb: () => void): () => void {
  _localSubs.add(cb)
  return () => _localSubs.delete(cb)
}

/** Test-only: close and drop the memoized channel so the next call re-creates it
 *  (e.g. against a stubbed BroadcastChannel). Not used in production. */
export function __resetCrossTabChannel(): void {
  _channel?.close()
  _channel = null
  _localSubs.clear()
  _storeSubs.clear()
}
