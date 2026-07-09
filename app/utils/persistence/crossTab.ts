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
// All of this is gated on the "Realtime sync" preference (default ON): with it off,
// nothing is broadcast or delivered, so tabs/devices stop live-updating until an
// explicit Save/refresh. A BroadcastChannel never delivers a message back to the
// instance that posted it, so a single module-level channel is loop-free within one
// tab: the posting tab's own cross-tab subscriber never re-fires.

import { realtimeSyncEnabled } from '~/sync/realtimePref'

export type CrossTabStore = 'links' | 'library' | 'widgets' | 'groups'

type CrossTabMessage = { store: CrossTabStore; id?: string }

let _channel: BroadcastChannel | null = null
// Same-tab subscribers (the realtime push scheduler). Fired on THIS tab's own signals.
const _localSubs = new Set<() => void>()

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
 *  only the affected item — a whole-store reload leaves `id` undefined. No-op when
 *  Realtime sync is off, or where BroadcastChannel is unavailable (SSR / unsupported). */
export function broadcastStoreChange(store: CrossTabStore, id?: string): void {
  if (!realtimeSyncEnabled()) return
  channel()?.postMessage({ store, id })
  fanOutLocal()
}

/** Signal a local syncable change NOT carried on this channel (e.g. the
 *  workspaces/layout blob, which reaches other tabs via a storage event). Fans out to
 *  same-tab subscribers only. No-op when Realtime sync is off. */
export function notifyLocalChange(): void {
  if (!realtimeSyncEnabled()) return
  fanOutLocal()
}

/** Run `cb` when ANOTHER tab reports the given store changed. The reporting item's
 *  `id` (if any) is passed through so per-item receivers can filter. Suppressed while
 *  Realtime sync is off. Returns an unsubscribe. */
export function onStoreChange(store: CrossTabStore, cb: (id?: string) => void): () => void {
  const ch = channel()
  if (!ch) return () => {}
  const handler = (e: MessageEvent) => {
    if (!realtimeSyncEnabled()) return
    const msg = e.data as CrossTabMessage | null
    if (msg?.store === store) cb(msg.id)
  }
  ch.addEventListener('message', handler)
  return () => ch.removeEventListener('message', handler)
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
}
