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
/** Which ACCOUNT the warm-boot cache belongs to. Without it, a brand-new account
 *  booting on a device that hosted someone else seeded its cloud row from THEIR
 *  cached layout — every screen and widget frame of the previous account leaked
 *  into the new one (empty-shelled, since the widget docs are per-account). */
export const WORKSPACES_OWNER_KEY = 'nexow:workspaces:owner:v1'

let _uid: string | null = null
let _adopt: ((blob: WorkspacesBlob) => void) | null = null
let _channel: RealtimeChannel | null = null
let _channelSeq = 0
let _pushTimer: ReturnType<typeof setTimeout> | null = null
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _reconcileTimer: ReturnType<typeof setTimeout> | null = null
let _pending: WorkspacesBlob | null = null
let _lastPushedJson = ''
let _rev = 0
let _lifecycleBound = false
/**
 * Whether this device has successfully READ the authoritative row (or established that
 * there isn't one). Until then pushing is refused.
 *
 * Without this, a failed initial fetch was merely console.warned: `_uid` was set, `_rev`
 * stayed 0, and useDashboards fell through to a fresh default workspace. The first
 * mutation then pushed that empty layout as rev 1 and destroyed the real cloud layout —
 * so one transient network error at boot could wipe every widget from every device. A
 * device that does not know the current state must not be allowed to define it.
 */
let _reconciled = false
/** This tab's writer identity, for recognizing our own realtime echoes by IDENTITY
 *  rather than by rev (see migration 0062 for why rev cannot do it). */
const _origin = `${Math.random().toString(36).slice(2, 10)}:${Date.now().toString(36)}`

/** Refresh the warm-boot cache from a cloud-adopted blob without echoing the
 *  write into the settings mirror machinery. */
function cacheLocally(blob: WorkspacesBlob): void {
  withMirrorSuppressed(() => {
    safeLocalSet(WORKSPACES_KEY, JSON.stringify(blob))
    if (_uid) safeLocalSet(WORKSPACES_OWNER_KEY, _uid)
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

/** Keep re-reading the authoritative row after a failed initial fetch. Until one
 *  succeeds this device stays read-only (see `_reconciled`), so recovering matters:
 *  otherwise the user's layout changes are held in memory for the whole session. */
function scheduleReconcileRetry(uid: string): void {
  if (_reconcileTimer) return
  _reconcileTimer = setTimeout(() => {
    _reconcileTimer = null
    void (async () => {
      const client = syncClient()
      if (!client || _uid !== uid || _reconciled) return
      const { data, error } = await client
        .from(TABLE)
        .select('layout, rev')
        .eq('user_id', uid)
        .maybeSingle()
      if (error) {
        scheduleReconcileRetry(uid)
        return
      }
      _reconciled = true
      if (data) adoptRemote(data)
      // Anything the user changed while we were read-only can now be pushed.
      void flushLayoutPush()
    })()
  }, RETRY_MS)
}

/** Queue a (debounced) direct push of the layout blob. No-op unless the sync is
 *  started (cloud mode, signed in), reconciled against the cloud, and the content
 *  actually changed. */
export function queueLayoutPush(blob: WorkspacesBlob): void {
  if (!_uid) return
  // Never let a device that hasn't read the authoritative row overwrite it.
  if (!_reconciled) return
  if (JSON.stringify(blob) === _lastPushedJson) return
  _pending = blob
  if (_pushTimer) clearTimeout(_pushTimer)
  _pushTimer = setTimeout(() => {
    _pushTimer = null
    void flushLayoutPush()
  }, PUSH_DEBOUNCE_MS)
}

/**
 * Push a pending blob now (debounce cancelled). Failures keep the blob pending and
 * retry — visibly, not silently.
 *
 * The write is a COMPARE-AND-SET against the rev we last saw. Losing means another
 * device wrote in the meantime: we adopt its row (which the RPC hands back) instead of
 * overwriting it, and re-queue our own blob so the local change is re-applied on top of
 * the newer base. The previous unconditional upsert made concurrent edits a coin flip
 * whose loser was deleted with no trace.
 */
export async function flushLayoutPush(): Promise<void> {
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  const uid = _uid
  const blob = _pending
  if (!uid || !blob || !_reconciled) return
  const client = syncClient()
  if (!client) return

  const { data, error } = await client.rpc('push_workspace_layout', {
    p_layout: blob as unknown as Record<string, unknown>,
    p_expected_rev: _rev,
    p_origin: _origin
  })
  if (error) {
    console.warn('[layout-sync] push failed, will retry:', error.message)
    scheduleRetry()
    return
  }

  const result = Array.isArray(data) ? data[0] : data
  if (!result) {
    scheduleRetry()
    return
  }

  if (result.won) {
    _rev = Number(result.rev ?? _rev + 1)
    _lastPushedJson = JSON.stringify(blob)
    if (_pending === blob) _pending = null
    return
  }

  // Somebody else's write is authoritative. Adopt it, then let the local change be
  // re-derived on top of the newer base by the next mutation/flush.
  console.warn('[layout-sync] push lost a concurrent write — adopting the newer layout')
  adoptRemote(result as { layout?: unknown; rev?: number | null })
  if (_pending === blob) _pending = null
  scheduleRetry()
}

/**
 * Start the layout sync for a signed-in cloud user: reconcile once (remote
 * wins; an absent row is seeded from the device cache) and go live on
 * Realtime. `adopt` is the in-place adoption hook (content-compare + gesture
 * guard) registered by useDashboards via the replicator.
 */
export async function startLayoutSync(
  uid: string,
  adopt: (blob: WorkspacesBlob) => void,
  /** Fresh-canvas factory, used instead of the device cache when the cache
   *  belongs to another account (see WORKSPACES_OWNER_KEY). */
  makeDefault?: () => WorkspacesBlob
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
    _reconciled = true
    adoptRemote(data)
  } else if (!error && !data) {
    // No row for this account yet. We now KNOW the cloud state (it's empty), so pushing
    // is safe; the CAS insert path (expected rev 0) tolerates a concurrent seeder.
    _reconciled = true
    if (import.meta.client) {
      try {
        const owner = localStorage.getItem(WORKSPACES_OWNER_KEY)
        const raw = localStorage.getItem(WORKSPACES_KEY)
        if (raw && (!owner || owner === uid)) {
          // First cutover for this account: seed the row from the device cache so
          // the existing workspace becomes the cloud truth. (No recorded owner =
          // a pre-stamp cache — the single-account legacy case.)
          queueLayoutPush(JSON.parse(raw) as WorkspacesBlob)
        } else if (raw) {
          // The cache belongs to ANOTHER account and this one is brand-new.
          // Seeding would leak the previous account's screens and widget frames
          // into this account — start from a fresh default instead. The canvas
          // already painted the stale cache (useDashboards' synchronous boot
          // read), so adopt the default in place rather than waiting for a reload.
          const fresh = makeDefault?.()
          if (fresh) {
            cacheLocally(fresh)
            _adopt?.(fresh)
            queueLayoutPush(fresh)
          } else {
            withMirrorSuppressed(() => localStorage.removeItem(WORKSPACES_KEY))
          }
        }
        withMirrorSuppressed(() => safeLocalSet(WORKSPACES_OWNER_KEY, uid))
      } catch {
        /* unreadable cache — the first real mutation will seed instead */
      }
    }
  } else if (error) {
    // Do NOT set _reconciled: this device does not know the cloud state, so it must not
    // be allowed to define it. The canvas still works from the warm-boot cache; pushes
    // stay disabled until a retry succeeds. Previously this was warn-and-continue, and
    // the empty default canvas that followed was pushed as rev 1 over the real layout.
    console.warn('[layout-sync] initial fetch failed — layout is read-only until it succeeds:', error.message)
    scheduleReconcileRetry(uid)
  }

  _channel = client
    .channel(`workspace-layout-${++_channelSeq}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE, filter: `user_id=eq.${uid}` },
      (payload) => {
        const row = payload.new as { layout?: unknown; rev?: number | null; origin?: string | null } | null
        if (!row?.layout) return
        // Our OWN write, recognized by writer identity. This used to be `rev <= _rev`,
        // which conflated "my echo" with "a peer's write that happens to carry the same
        // number" — precisely the case two devices produce when they push concurrently,
        // so the losing device discarded the winning layout and diverged forever.
        if (row.origin && row.origin === _origin) {
          // Still track the rev so our next CAS uses the right expectation.
          _rev = Math.max(_rev, Number(row.rev ?? 0))
          return
        }
        // A peer's write. Older-or-equal revs are genuinely stale (out-of-order delivery).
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
  if (_reconcileTimer) {
    clearTimeout(_reconcileTimer)
    _reconcileTimer = null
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
  // The next account must re-read before it may write.
  _reconciled = false
}
