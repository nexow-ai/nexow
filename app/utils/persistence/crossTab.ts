// Cross-tab change signals over a single BroadcastChannel.
//
// Stores whose reactive state is derived from IndexedDB can't observe another tab's
// writes (IndexedDB fires no cross-tab change event, and each tab holds its own Vue
// state). After a LOCAL mutation a store publishes a lightweight "this store
// changed" ping; other tabs reload the affected store from IndexedDB. The semantics
// are reload / last-writer-wins — NOT a conflict merge (that stays a separate, much
// larger effort per SCALABILITY_BACKLOG #40). The workspaces blob is handled
// separately by a `storage` listener since it lives in localStorage.
//
// A BroadcastChannel never delivers a message back to the instance that posted it,
// so a single module-level channel is inherently loop-free within one tab: the
// posting tab's own subscriber never re-fires.

export type CrossTabStore = 'links' | 'library' | 'widgets'

let _channel: BroadcastChannel | null = null

function channel(): BroadcastChannel | null {
  if (!import.meta.client || typeof BroadcastChannel === 'undefined') return null
  if (!_channel) _channel = new BroadcastChannel('nexow-crosstab')
  return _channel
}

/** Tell other tabs that a store changed locally. No-op where BroadcastChannel is
 *  unavailable (SSR / unsupported browser). */
export function broadcastStoreChange(store: CrossTabStore): void {
  channel()?.postMessage({ store })
}

/** Run `cb` when ANOTHER tab reports the given store changed. Returns an unsubscribe. */
export function onStoreChange(store: CrossTabStore, cb: () => void): () => void {
  const ch = channel()
  if (!ch) return () => {}
  const handler = (e: MessageEvent) => {
    if ((e.data as { store?: CrossTabStore } | null)?.store === store) cb()
  }
  ch.addEventListener('message', handler)
  return () => ch.removeEventListener('message', handler)
}

/** Test-only: close and drop the memoized channel so the next call re-creates it
 *  (e.g. against a stubbed BroadcastChannel). Not used in production. */
export function __resetCrossTabChannel(): void {
  _channel?.close()
  _channel = null
}
