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
import { onWake } from '~/sync/wake'
import { withDeadline } from '~/sync/bootProgress'
import type { WorkspacesBlob } from '~/sync/shred'

const PUSH_DEBOUNCE_MS = 500
const RETRY_MS = 5000
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
const TABLE = 'workspace_layouts'
/** Which ACCOUNT the warm-boot cache belongs to. Without it, a brand-new account
 *  booting on a device that hosted someone else seeded its cloud row from THEIR
 *  cached layout — every screen and widget frame of the previous account leaked
 *  into the new one (empty-shelled, since the widget docs are per-account). */
export const WORKSPACES_OWNER_KEY = 'nexow:workspaces:owner:v1'

let _uid: string | null = null
let _adopt: ((blob: WorkspacesBlob) => void) | null = null
/** Fresh-canvas factory (see startLayoutSync), kept so a LATE reconcile can seed
 *  through the same path the boot reconcile uses. */
let _makeDefault: (() => WorkspacesBlob) | null = null
let _channel: RealtimeChannel | null = null
let _channelSeq = 0
let _pushTimer: ReturnType<typeof setTimeout> | null = null
let _retryTimer: ReturnType<typeof setTimeout> | null = null
let _reconcileTimer: ReturnType<typeof setTimeout> | null = null
let _resubTimer: ReturnType<typeof setTimeout> | null = null
let _resubAttempt = 0
let _unbindWake: (() => void) | null = null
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

/**
 * Key-order-insensitive serialization, for every "did the content change?"
 * comparison in this module. Postgres jsonb does not preserve key order, so a
 * blob adopted from the row NEVER matches the same tree serialized client-side
 * with plain JSON.stringify — every adopting tab then believed it held a local
 * change and pushed a spurious rev. Worse than churn: a tab that adopted before
 * a peer's deletion re-pushed its (semantically identical, textually different)
 * pre-deletion tree on its next flush, beating the deletion's CAS — the
 * deleted-widgets-resurrect loop. Pushes still send the blob as-is; only the
 * equality guard canonicalizes.
 */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v
  )
}

/** Refresh the warm-boot cache from a cloud-adopted blob without echoing the
 *  write into the settings mirror machinery. */
function cacheLocally(blob: WorkspacesBlob): void {
  withMirrorSuppressed(() => {
    safeLocalSet(WORKSPACES_KEY, JSON.stringify(blob))
    if (_uid) safeLocalSet(WORKSPACES_OWNER_KEY, _uid)
  })
}

/** Is this row's payload a layout we can actually put on the canvas? An empty
 *  workspaces array counts as NOT usable: normalize() indexes workspaces[0], and the
 *  app never legitimately produces a zero-workspace tree (see the RPC's guard). */
function usableLayout(layout: WorkspacesBlob | undefined): layout is WorkspacesBlob {
  return !!layout && Array.isArray(layout.workspaces) && layout.workspaces.length > 0
}

function adoptRemote(row: { layout?: unknown; rev?: number | null }): void {
  const layout = row.layout as WorkspacesBlob | undefined
  // Track the rev even when the payload is unusable. The rev is the row's CAS
  // identity, independent of whether we can read its content — and leaving it at 0
  // used to LOCK THE DEVICE OUT permanently: every push went down the "I believe no
  // row exists" insert path, hit the conflict, came back as a loss, and failed to
  // adopt all over again. The layout then lived in memory only and died on reload.
  // Tracking it lets this device overwrite the corrupt row and heal the account.
  _rev = Number(row.rev ?? _rev)
  if (!usableLayout(layout)) return
  _lastPushedJson = canonical(layout)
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

/**
 * Re-read the authoritative row and adopt it when it is newer than what this tab
 * holds. The shared recovery primitive behind reconcile retries, channel rejoins
 * (gap recovery — realtime does not replay rows missed while the socket was dead)
 * and wake-ups. Returns false when the read failed (callers decide whether to
 * reschedule).
 *
 * Skipped in favour of a flush while a local change is PENDING: pushing first lets
 * the CAS decide, and a lost push adopts the newer row anyway — whereas adopting
 * first would overwrite the local edit with whatever the cloud held.
 */
async function refetchLayoutRow(force = false): Promise<boolean> {
  const uid = _uid
  if (!uid) return true
  if (!force && _pending && _reconciled) {
    void flushLayoutPush()
    return true
  }
  const client = syncClient()
  if (!client) return false
  const { data, error } = await client
    .from(TABLE)
    .select('layout, rev, origin')
    .eq('user_id', uid)
    .maybeSingle()
  if (_uid !== uid) return true
  if (error) return false
  // A successful read (row or provably-absent row) reconciles the device: it now
  // KNOWS the cloud state, so pushing is allowed again.
  _reconciled = true
  const rev = Number((data as { rev?: number | null } | null)?.rev ?? 0)
  if (data && rev > _rev) adoptRemote(data)
  return true
}

/**
 * Publish the device's cached layout as the account's first cloud row.
 *
 * Runs when we have PROVEN there is no authoritative row — at boot, and again when a
 * retried reconcile finally succeeds and still finds none. That second caller matters:
 * pushes are refused while unreconciled, so everything the user did during a failed-
 * fetch session exists only in localStorage. Without seeding here it would stay there
 * until the next mutation happened to fire — and a reload in between would look like
 * the work was never saved.
 */
function seedFromDeviceCache(uid: string): void {
  if (!import.meta.client) return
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
      const fresh = _makeDefault?.()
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

/**
 * Bring this device's layout up to date with the server, right now, and report
 * whether that succeeded.
 *
 * For callers about to make a DESTRUCTIVE decision from the layout — chiefly orphan
 * recovery, which deletes every widget record whose id the layout doesn't mention.
 * A device that is merely "reconciled" may have read the row minutes ago; a widget
 * another device added since then is not an orphan, and deleting it would tombstone
 * a live widget account-wide. Pending local edits are flushed first so the freshly
 * read row already includes them.
 *
 * Returns false when the row could not be read, which such callers must treat as
 * "do nothing" — leaving an orphan un-recovered costs a stray record; sweeping
 * against an unknown layout costs the user their work.
 */
export async function ensureLayoutFresh(): Promise<boolean> {
  if (!_uid) return false
  if (_pending) await flushLayoutPush()
  return refetchLayoutRow(true)
}

/** Keep re-reading the authoritative row after a failed initial fetch. Until one
 *  succeeds this device stays read-only (see `_reconciled`), so recovering matters:
 *  otherwise the user's layout changes are held in memory for the whole session. */
function scheduleReconcileRetry(uid: string): void {
  if (_reconcileTimer) return
  _reconcileTimer = setTimeout(() => {
    _reconcileTimer = null
    void (async () => {
      if (_uid !== uid || _reconciled) return
      const hadRow = _rev > 0
      const ok = await refetchLayoutRow()
      if (!ok) {
        scheduleReconcileRetry(uid)
        return
      }
      // Reconciled at last, and the account has no layout row: this device's cache is
      // the only copy of everything done during the read-only session — seed it.
      if (!hadRow && _rev === 0) seedFromDeviceCache(uid)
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
  // Never publish a zero-workspace tree. The app cannot legitimately produce one
  // (createDefaultState makes two, normalize keeps ≥1 screen each, removeWorkspace
  // refuses the last), so an empty blob here means local corruption or a torn read —
  // and publishing it would spread that damage to every device. The canvas keeps
  // whatever it has; the RPC enforces the same rule server-side for older clients.
  if (!usableLayout(blob)) return
  if (canonical(blob) === _lastPushedJson) return
  _pending = blob
  if (_pushTimer) clearTimeout(_pushTimer)
  _pushTimer = setTimeout(() => {
    _pushTimer = null
    void flushLayoutPush()
  }, PUSH_DEBOUNCE_MS)
}

/** What a flush attempt did — callers that publish programmatically (privacy-mode
 *  deactivation) need to know whether their blob became authoritative. */
export type LayoutPushOutcome = 'noop' | 'retry' | 'pushed' | 'adopted'

/**
 * Push a pending blob now (debounce cancelled). Failures keep the blob pending and
 * retry — visibly, not silently.
 *
 * The write is a COMPARE-AND-SET against the rev we last saw. Losing means another
 * device wrote in the meantime: we adopt its row (which the RPC hands back) instead
 * of overwriting it — blob-level last-writer-wins, with the losing state recoverable
 * from the server-side rev history. The previous unconditional upsert made concurrent
 * edits a coin flip whose loser was deleted with no trace.
 */
export async function flushLayoutPush(): Promise<LayoutPushOutcome> {
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  const uid = _uid
  const blob = _pending
  if (!uid || !blob || !_reconciled) return 'noop'
  const client = syncClient()
  if (!client) return 'retry'

  const { data, error } = await client.rpc('push_workspace_layout', {
    p_layout: blob as unknown as Record<string, unknown>,
    p_expected_rev: _rev,
    p_origin: _origin
  })
  if (error) {
    console.warn('[layout-sync] push failed, will retry:', error.message)
    scheduleRetry()
    return 'retry'
  }

  const result = Array.isArray(data) ? data[0] : data
  if (!result) {
    scheduleRetry()
    return 'retry'
  }

  if (result.won) {
    _rev = Number(result.rev ?? _rev + 1)
    _lastPushedJson = canonical(blob)
    // Keep the warm-boot cache in step with the row this tab just authored. The
    // canvas persist path already wrote it, but pushes that DIDN'T come through it
    // (privacy-mode deactivation publishing the carried-out layout after a reconcile
    // adopted the stale cloud row into the cache) would otherwise leave localStorage
    // and the authoritative row disagreeing until the next mutation.
    cacheLocally(blob)
    if (_pending === blob) _pending = null
    return 'pushed'
  }

  // Lost the CAS to a row with IDENTICAL content — the sibling-tab echo race: tab B
  // adopts this very blob through the localStorage `storage` event before its own
  // realtime echo arrives, re-pushes it under a stale expected rev, and loses to the
  // original write. Nothing diverged; adopt the rev quietly instead of the warn +
  // retry churn (which used to bump revs and re-fan the storage event).
  if (canonical(result.layout) === canonical(blob)) {
    _rev = Number(result.rev ?? _rev)
    _lastPushedJson = canonical(blob)
    if (_pending === blob) _pending = null
    return 'pushed'
  }

  // Somebody else's write is authoritative and genuinely different. Adopt it — which
  // replaces the canvas, so the local change this blob carried is superseded (blob-level
  // LWW; the rev history on the server keeps the losing state recoverable).
  console.warn('[layout-sync] push lost a concurrent write — adopting the newer layout')
  adoptRemote(result as { layout?: unknown; rev?: number | null })
  if (_pending === blob) _pending = null
  return 'adopted'
}

/** One read of the account's authoritative layout row. Exposed so the boot can
 *  START this fetch while hydrateFromCloud's paged pull is still on the wire
 *  (workspace_layouts is independent of user_docs) and hand the in-flight
 *  promise to startLayoutSync — which still ADOPTS/SEEDS only after hydration,
 *  in its original order. Never rejects: failures come back as `error`, and
 *  land on the same read-only reconcile-retry path a direct fetch failure does.
 *  Slight staleness from the early read self-heals — the realtime join's gap
 *  recovery re-reads the row, and higher-rev events win over the adopted copy. */
export async function fetchLayoutRowOnce(
  uid: string
): Promise<{ data: { layout?: unknown; rev?: number | null } | null; error: { message: string } | null }> {
  const client = syncClient()
  if (!client) return { data: null, error: { message: 'sync client unavailable' } }
  try {
    // A hung read must not hold the splash. The failure path below is the same one
    // a network error takes: the canvas paints from the warm-boot cache and a
    // retry adopts the row when it finally arrives.
    return await withDeadline(
      Promise.resolve(client.from(TABLE).select('layout, rev').eq('user_id', uid).maybeSingle()),
      20_000,
      'layout read timed out'
    )
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }
  }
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
  makeDefault?: () => WorkspacesBlob,
  /** An already-in-flight fetchLayoutRowOnce(uid) started by the boot to
   *  overlap this round-trip with cloud hydration. Absent → fetch here. */
  prefetched?: ReturnType<typeof fetchLayoutRowOnce>
): Promise<void> {
  stopLayoutSync()
  if (!uid) return
  _uid = uid
  _adopt = adopt
  _makeDefault = makeDefault ?? null

  const client = syncClient()
  if (!client) return

  const { data, error } = await (prefetched ?? fetchLayoutRowOnce(uid))
  if (!error && data) {
    _reconciled = true
    adoptRemote(data)
  } else if (!error && !data) {
    // No row for this account yet. We now KNOW the cloud state (it's empty), so pushing
    // is safe; the CAS insert path (expected rev 0) tolerates a concurrent seeder.
    _reconciled = true
    seedFromDeviceCache(uid)
  } else if (error) {
    // Do NOT set _reconciled: this device does not know the cloud state, so it must not
    // be allowed to define it. The canvas still works from the warm-boot cache; pushes
    // stay disabled until a retry succeeds. Previously this was warn-and-continue, and
    // the empty default canvas that followed was pushed as rev 1 over the real layout.
    console.warn('[layout-sync] initial fetch failed — layout is read-only until it succeeds:', error.message)
    scheduleReconcileRetry(uid)
  }

  subscribeLayoutChannel(uid)

  // Wake recovery: a thawed mobile tab must not wait for a heartbeat timeout to learn
  // its channel died, nor for the next peer event to learn what it missed.
  _unbindWake?.()
  _unbindWake = onWake(() => {
    if (_uid !== uid) return
    ensureLayoutChannelAlive(uid)
    void refetchLayoutRow()
  })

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

/**
 * Subscribe the layout channel with the same survival kit the doc feed has: a status
 * callback with a generation guard, capped-backoff resubscribe on failure, and gap
 * recovery on every (re)join. The previous bare `.subscribe()` meant a channel that
 * died while the tab was backgrounded stayed dead — and since realtime never replays
 * missed rows, a device could sleep through every peer's layout pushes and only find
 * out at the next full reload. That IS the "desktop changes never reach the phone"
 * symptom for everything that lives in the layout blob (widget frames, screens,
 * workspaces).
 */
function subscribeLayoutChannel(uid: string): void {
  const client = syncClient()
  if (!client) return
  const ch = client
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
  _channel = ch
  ch.subscribe((status) => {
    // Generation guard — removeChannel delivers a final CLOSED to the channel it
    // replaced; without the identity check that echo would tear down the healthy
    // replacement every backoff period forever (the replicator's lesson).
    if (_uid !== uid || _channel !== ch) return
    if (status === 'SUBSCRIBED') {
      _resubAttempt = 0
      // Gap recovery: rows pushed while this channel was down were never delivered
      // and never will be — re-read the authoritative row instead of hoping.
      void refetchLayoutRow()
      return
    }
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      scheduleLayoutResubscribe(uid)
    }
  })
}

function scheduleLayoutResubscribe(uid: string): void {
  if (_resubTimer || _uid !== uid) return
  const delay = RESUBSCRIBE_DELAYS_MS[Math.min(_resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
  _resubAttempt++
  _resubTimer = setTimeout(() => {
    _resubTimer = null
    if (_uid !== uid) return
    const client = syncClient()
    // Detach BEFORE removeChannel so the generation guard ignores the final CLOSED.
    const old = _channel
    _channel = null
    if (old && client) void client.removeChannel(old)
    subscribeLayoutChannel(uid)
  }, delay)
}

/** Resubscribe NOW if the channel is not (re)joining — wake path. The backoff timer
 *  the OS froze may be tens of seconds out; a user looking at the screen shouldn't
 *  wait for it. */
function ensureLayoutChannelAlive(uid: string): void {
  if (_uid !== uid) return
  const state = (_channel as unknown as { state?: string } | null)?.state
  if (state === 'joined' || state === 'joining') return
  if (_resubTimer) {
    clearTimeout(_resubTimer)
    _resubTimer = null
  }
  _resubAttempt = 0
  const client = syncClient()
  const old = _channel
  _channel = null
  if (old && client) void client.removeChannel(old)
  subscribeLayoutChannel(uid)
}

/** Whether the direct workspace_layouts sync is live (signed-in cloud mode).
 *  Cross-tab layout adoption keys off this: while the sync runs, sibling tabs
 *  converge through the rev-guarded realtime channel, and the raw localStorage
 *  `storage` event — which carries no recency information — must not be an
 *  adoption source (see the listener in useDashboards). */
/** The layout revision this tab has adopted or written. A Copilot server run that just
 *  wrote the layout tells the tab which revision to wait for before it switches the
 *  view onto what that write created (see CopilotBrowserCall.afterRev). */
export function currentLayoutRev(): number {
  return _rev
}

export function isLayoutSyncActive(): boolean {
  return !!_uid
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
  if (_resubTimer) {
    clearTimeout(_resubTimer)
    _resubTimer = null
  }
  _resubAttempt = 0
  _unbindWake?.()
  _unbindWake = null
  if (_channel) {
    void syncClient()?.removeChannel(_channel)
    _channel = null
  }
  _uid = null
  _adopt = null
  _makeDefault = null
  _pending = null
  _lastPushedJson = ''
  _rev = 0
  // The next account must re-read before it may write.
  _reconciled = false
}
