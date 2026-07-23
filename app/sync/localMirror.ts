// The localStorage seam of cloud mode.
//
// In cloud mode, localStorage is a device-local MIRROR of the cloud rows: the
// synchronous boot path (splash colors, useDashboards' first read, every persisted
// pref) keeps reading it exactly as before, and this module makes every relevant
// WRITE replicate without touching the dozens of writers:
//
//   Storage.prototype.setItem is patched (cloud mode only, installed by the boot
//   plugin) so that a write to
//     * the workspaces blob ('nexow:workspaces:v1') → shreds + diffs against the doc
//       cache and enqueues the changed tree/screen docs;
//     * a durable settings key (isSettingsDocKey) → enqueues a settings doc.
//
// One interception point covers useDashboards' debounced persist, every settings
// store, manual backup restores, and future writers alike. The replicator's own
// mirror writes run inside withMirrorSuppressed() so a remote apply never echoes
// back into the outbox.
//
// removeItem on a settings key tombstones its doc; wipes (logout) run suppressed —
// clearing the DEVICE must never delete the CLOUD.

import { isCloudMode } from '~/sync/mode'
import { isSettingsDocKey } from '~/sync/docTypes'
import { enqueueDoc } from '~/sync/outbox'
import { cacheGet, cacheHas } from '~/sync/cache'

export const WORKSPACES_KEY = 'nexow:workspaces:v1'

let _suppressed = 0
let _installed = false

/** Run `fn` with mirror replication off — for writes that APPLY cloud state to the
 *  device (hydration, remote applies) and for device wipes. */
export function withMirrorSuppressed<T>(fn: () => T): T {
  _suppressed++
  try {
    return fn()
  } finally {
    _suppressed--
  }
}

export function mirrorSuppressed(): boolean {
  return _suppressed > 0
}

/** Async-safe variant: keeps suppression held across the whole promise, not just
 *  until the first await (the sync wrapper's finally would fire the moment an async
 *  fn returns its promise). Used by the privacy-mode moves, whose device
 *  imports/wipes are multi-await operations. */
export async function withMirrorSuppressedAsync<T>(fn: () => Promise<T>): Promise<T> {
  _suppressed++
  try {
    return await fn()
  } finally {
    _suppressed--
  }
}

/** Replicate one local write. Exposed for the installer below and for call sites
 *  that write through non-Storage paths.
 *
 *  The workspaces blob is deliberately NOT handled here anymore: layout
 *  persistence goes straight to the dedicated `workspace_layouts` row (see
 *  sync/layoutSync.ts), and the localStorage write is only its warm-boot
 *  cache. Only durable settings keys still ride the user_docs channel. */
export function replicateLocalWrite(key: string, value: string): void {
  if (!isCloudMode() || mirrorSuppressed()) return
  if (isSettingsDocKey(key)) {
    // Value-equality guard — the echo breaker. A remote settings apply reloads the
    // store, whose persist watcher re-writes the SAME string ~200ms later (outside
    // any suppression window); enqueueing it would bump the cloud row, ping the
    // other device, and ping-pong the doc between tabs forever.
    if (cacheGet<{ v?: unknown }>('settings', key)?.v === value) return
    enqueueDoc('settings', key, { v: value })
  }
}

function replicateLocalRemove(key: string): void {
  if (!isCloudMode() || mirrorSuppressed()) return
  // Removing the workspaces blob locally only happens inside wipes (suppressed);
  // an unsuppressed remove must not nuke the cloud tree — ignore it.
  // Settings keys tombstone only when the cloud actually holds the doc (the
  // same-value guard's remove analogue).
  if (isSettingsDocKey(key) && cacheHas('settings', key)) enqueueDoc('settings', key, null)
}

/**
 * Patch localStorage writes to replicate (idempotent; installed once per tab by the
 * cloud boot plugin). Patches the prototype but only reacts for the window's
 * localStorage instance — sessionStorage (window-scoped view state) never syncs.
 */
export function installLocalMirrorReplication(): void {
  if (_installed || typeof window === 'undefined' || typeof Storage === 'undefined') return
  _installed = true
  const proto = Storage.prototype
  const origSet = proto.setItem
  const origRemove = proto.removeItem
  proto.setItem = function (key: string, value: string) {
    origSet.call(this, key, value)
    if (this === window.localStorage) replicateLocalWrite(key, value)
  }
  proto.removeItem = function (key: string) {
    origRemove.call(this, key)
    if (this === window.localStorage) replicateLocalRemove(key)
  }
}

/** Test hook: forget install/suppression state (the prototype patch itself is
 *  per-environment and harmless to leave). */
export function __resetLocalMirror(): void {
  _suppressed = 0
}
