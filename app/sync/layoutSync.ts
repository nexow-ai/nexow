// Direct-to-Supabase persistence for the workspace layout (cloud mode only).
//
// Once signed in, the dedicated `workspace_layouts` row (one jsonb blob per
// user) is the SOURCE OF TRUTH for the layout; localStorage keeps only a
// warm-boot cache so the canvas paints instantly before the fetch lands. This
// replaces the old path where the layout rode the generic user_docs channel
// behind a patched Storage.setItem — an invisible multi-stage chain whose
// silent death stranded workspaces in memory only.
//
// Model:
//   mutation → useDashboards flushPersist → queueLayoutPush (debounced 500ms)
//     → upsert workspace_layouts (rev = last known + 1)
//   boot → startLayoutSync: fetch row (remote WINS; a missing row is seeded
//     from the device cache) + Realtime subscribe (rows with rev ≤ our last
//     pushed rev are our own echoes and are dropped).
//
// Signed out / privacy mode: never started — queueLayoutPush is a no-op.

import type { RealtimeChannel } from '@supabase/supabase-js'
import { syncClient } from '~/sync/session'
import { withMirrorSuppressed, WORKSPACES_KEY } from '~/sync/localMirror'
import { safeLocalSet } from '~/utils/persistence/safeStorage'
import type { WorkspacesBlob } from '~/sync/shred'

const PUSH_DEBOUNCE_MS = 500
const RETRY_MS = 5000
const TABLE = 'workspace_layouts'

let _uid: string | null = null
let _adopt: ((blob: WorkspacesBlob) => void) | null = null
let _channel: RealtimeChannel | null = null
let _channelSeq = 0
let _pushTimer: ReturnType<typeof setTimeout> | null = null
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _pending: WorkspacesBlob | null = null
let _lastPushedJson = ''
let _rev = 0
let _lifecycleBound = false

/** Refresh the warm-boot cache from a cloud-adopted blob without echoing the
 *  write into the settings mirror machinery. */
function cacheLocally(blob: WorkspacesBlob): void {
  withMirrorSuppressed(() => {
    safeLocalSet(WORKSPACES_KEY, JSON.stringify(blob))
  })
}

function adoptRemote(row: { layout?: unknown; rev?: number | null }): void {
  const layout = row.layout as WorkspacesBlob | undefined
  if (!layout || !Array.isArray(layout.workspaces)) return
  _rev = Number(row.rev ?? _rev)
  _lastPushedJson = JSON.stringify(layout)
  cacheLocally(layout)
  _adopt?.(layout)
}

function scheduleRetry(): void {
  if (_retryTimer) return
  _retryTimer = setTimeout(() => {
    _retryTimer = null
    void flushLayoutPush()
  }, RETRY_MS)
}

/** Queue a (debounced) direct push of the layout blob. No-op unless the sync is
 *  started (cloud mode, signed in) and the content actually changed. */
export function queueLayoutPush(blob: WorkspacesBlob): void {
  if (!_uid) return
  if (JSON.stringify(blob) === _lastPushedJson) return
  _pending = blob
  if (_pushTimer) clearTimeout(_pushTimer)
  _pushTimer = setTimeout(() => {
    _pushTimer = null
    void flushLayoutPush()
  }, PUSH_DEBOUNCE_MS)
}

/** Push a pending blob now (debounce cancelled). Failures keep the blob pending
 *  and retry — visibly, not silently. */
export async function flushLayoutPush(): Promise<void> {
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  const uid = _uid
  const blob = _pending
  if (!uid || !blob) return
  const client = syncClient()
  if (!client) return
  const rev = _rev + 1
  const { error } = await client
    .from(TABLE)
    .upsert({ user_id: uid, layout: blob, rev, updated_at: new Date().toISOString() })
  if (error) {
    console.warn('[layout-sync] push failed, will retry:', error.message)
    scheduleRetry()
    return
  }
  _rev = rev
  _lastPushedJson = JSON.stringify(blob)
  // A newer blob may have been queued while the upsert was in flight.
  if (_pending === blob) _pending = null
}

/**
 * Start the layout sync for a signed-in cloud user: reconcile once (remote
 * wins; an absent row is seeded from the device cache) and go live on
 * Realtime. `adopt` is the in-place adoption hook (content-compare + gesture
 * guard) registered by useDashboards via the replicator.
 */
export async function startLayoutSync(
  uid: string,
  adopt: (blob: WorkspacesBlob) => void
): Promise<void> {
  stopLayoutSync()
  if (!uid) return
  _uid = uid
  _adopt = adopt

  const client = syncClient()
  if (!client) return

  const { data, error } = await client
    .from(TABLE)
    .select('layout, rev')
    .eq('user_id', uid)
    .maybeSingle()
  if (!error && data) {
    adoptRemote(data)
  } else if (!error && !data && import.meta.client) {
    // First cutover for this account: seed the row from the device cache so the
    // existing workspace becomes the cloud truth.
    try {
      const raw = localStorage.getItem(WORKSPACES_KEY)
      if (raw) queueLayoutPush(JSON.parse(raw) as WorkspacesBlob)
    } catch {
      /* unreadable cache — the first real mutation will seed instead */
    }
  } else if (error) {
    console.warn('[layout-sync] initial fetch failed:', error.message)
  }

  _channel = client
    .channel(`workspace-layout-${++_channelSeq}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE, filter: `user_id=eq.${uid}` },
      (payload) => {
        const row = payload.new as { layout?: unknown; rev?: number | null } | null
        if (!row?.layout) return
        // rev ≤ what this tab already pushed/adopted = our own echo (or stale).
        if (Number(row.rev ?? 0) <= _rev) return
        adoptRemote(row)
      }
    )
    .subscribe()

  if (import.meta.client && !_lifecycleBound) {
    _lifecycleBound = true
    // Flush the debounce window when the tab hides/closes — same guarantee the
    // localStorage cache already has.
    const flush = () => {
      void flushLayoutPush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }
}

/** Stop syncing (sign-out, account switch, move to privacy mode). Pending
 *  content is dropped with the session — the device wipe/bank flows own it. */
export function stopLayoutSync(): void {
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  if (_retryTimer) {
    clearTimeout(_retryTimer)
    _retryTimer = null
  }
  if (_channel) {
    void syncClient()?.removeChannel(_channel)
    _channel = null
  }
  _uid = null
  _adopt = null
  _pending = null
  _lastPushedJson = ''
  _rev = 0
}
