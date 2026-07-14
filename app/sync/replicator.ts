// The cloud-mode replication engine: hydrates the in-memory doc cache from Supabase,
// keeps it live over one realtime channel per user, and fans applied remote changes
// out to the app's existing invalidation surfaces.
//
// Data flow:
//
//   local edit → store seam → outbox (optimistic cache write, debounced batch upsert)
//   remote edit → postgres_changes event (advisory: payload ignored) → delta pull
//                (rows where updated_at > watermark) → apply → mirrors + store pings
//
// The delta pull doubles as gap recovery: any event, and every (re)SUBSCRIBE, simply
// asks "what's newer than my watermark?" — so a dropped websocket, a throttled tab,
// or a burst of events all converge through the same idempotent path. Nothing in the
// old codebase handled reconnects; per-entity replication cannot skip that (a missed
// event here is silent divergence, not a stale badge).
//
// Echo suppression: rows written by this tab carry its origin id. Events with our
// origin only advance the watermark; foreign events trigger the pull. A remote row is
// additionally skipped while a local write for the same doc is still queued — the
// pending local edit wins and flushes over it (pending-writes shadow).
//
// Account switches go A→B without passing through null, so the channel tracks the
// uid it is bound to and re-subscribes on change (the useBotSignals rebind
// pattern — a bare "already started" guard would leave the channel filtered
// on the previous account forever).

import { ref, type Ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { DocCollection, DocRow } from '~/sync/docTypes'
import { TREE_DOC_ID, isSettingsDocKey, rowFromRecord } from '~/sync/docTypes'
import {
  cacheApplyRow,
  cacheEntries,
  cacheGet,
  cacheReplaceAll,
  cacheClear,
  watermark,
  advanceWatermark
} from '~/sync/cache'
import { flushOutbox, clearOutbox, hasPendingWrite, originId, outboxStatus } from '~/sync/outbox'
import { syncClient, liveUid } from '~/sync/session'
import { assembleWorkspacesBlob, type WorkspacesBlob, type WorkspaceTreeDoc } from '~/sync/shred'
import { withMirrorSuppressed, WORKSPACES_KEY } from '~/sync/localMirror'
import { emitStoreChangeLocally, type CrossTabStore } from '~/utils/persistence/crossTab'
import { safeLocalSet } from '~/utils/persistence/safeStorage'

const WORKSPACES_MIRROR_KEY = WORKSPACES_KEY
const PAGE_SIZE = 500
const EVENT_COALESCE_MS = 150
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

export type FeedStatus = 'off' | 'connecting' | 'live' | 'offline'

const _feedStatus: Ref<FeedStatus> = ref('off')
const _hydrated: Ref<boolean> = ref(false)

let _channel: RealtimeChannel | null = null
let _channelUserId: string | null = null
let _channelSeq = 0
let _stopping = false
let _resubscribeTimer: ReturnType<typeof setTimeout> | null = null
let _resubscribeAttempt = 0
let _pullTimer: ReturnType<typeof setTimeout> | null = null
let _pulling: Promise<void> | null = null
let _exitFlushBound = false

/** Live feed status, for the header indicator (combined with outboxStatus()). */
export function feedStatus(): Ref<FeedStatus> {
  return _feedStatus
}

/** True once the cache holds a full hydration for the current account. */
export function cloudHydrated(): Ref<boolean> {
  return _hydrated
}

// ---------------------------------------------------------------------------------
// Remote-apply fan-out registries. Stores register once (from a Nuxt-context plugin
// or composable init); the replicator itself stays Nuxt-free.
// ---------------------------------------------------------------------------------

let _workspacesAdopter: ((blob: WorkspacesBlob) => void) | null = null
const _collectionAppliers = new Map<DocCollection, (ids: string[]) => void>()
let _settingsApplier: ((keys: string[]) => void) | null = null

/** useDashboards registers its in-place blob adoption (content-compare + gesture
 *  guard) so remote layout changes land without a reload. */
export function registerWorkspacesAdopter(fn: (blob: WorkspacesBlob) => void): void {
  _workspacesAdopter = fn
}

/** A store registers a reload hook for remotely-changed docs of its collection. */
export function registerCollectionApplier(collection: DocCollection, fn: (ids: string[]) => void): void {
  _collectionAppliers.set(collection, fn)
}

/** The boot plugin registers a settings-key applier (appearance/shortcuts/locale
 *  reloads need Nuxt context the replicator doesn't have). */
export function registerSettingsApplier(fn: (keys: string[]) => void): void {
  _settingsApplier = fn
}

// ---------------------------------------------------------------------------------
// Mirrors: localStorage copies of layout + settings, so the synchronous boot path
// (splash colors, useDashboards' first read) and every unchanged store keep working.
// The mirror is a CACHE of the cloud — rewritten on hydration, patched on remote
// apply, wiped on logout.
// ---------------------------------------------------------------------------------

function writeWorkspacesMirror(): WorkspacesBlob | null {
  const tree = cacheGet<WorkspaceTreeDoc>('workspaces', TREE_DOC_ID)
  const screens = new Map<string, Dashboard>(
    cacheEntries<Dashboard>('screen').map(([id, d]) => [id, d])
  )
  const blob = assembleWorkspacesBlob(tree, screens)
  // Suppressed: applying CLOUD state to the device must never echo back into the
  // outbox through the localStorage replication patch.
  withMirrorSuppressed(() => {
    try {
      if (blob) safeLocalSet(WORKSPACES_MIRROR_KEY, JSON.stringify(blob))
      else localStorage.removeItem(WORKSPACES_MIRROR_KEY)
    } catch {
      /* mirror write best-effort — the cache is authoritative in cloud mode */
    }
  })
  return blob
}

function writeSettingsMirror(): void {
  if (typeof localStorage === 'undefined') return
  const cloudKeys = new Map<string, string>()
  for (const [key, doc] of cacheEntries<{ v?: unknown }>('settings')) {
    if (typeof doc?.v === 'string') cloudKeys.set(key, doc.v)
  }
  withMirrorSuppressed(() => {
    // Remove settings-class keys the cloud no longer has, then write what it does.
    // Ephemeral chrome (welcome flags, consent, panel state) is deliberately left
    // alone — it is device-local in both modes.
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && isSettingsDocKey(k) && !cloudKeys.has(k)) stale.push(k)
    }
    for (const k of stale) localStorage.removeItem(k)
    for (const [k, v] of cloudKeys) {
      try {
        localStorage.setItem(k, v)
      } catch {
        /* quota — mirror best-effort */
      }
    }
  })
}

// ---------------------------------------------------------------------------------
// Hydration
// ---------------------------------------------------------------------------------

/**
 * Full hydration: pull every doc of the account, clean-replace the cache, rewrite
 * the localStorage mirrors. Called on boot and on account switch, BEFORE the
 * workspace mounts / rehydrates. Throws on failure — the caller decides whether to
 * gate the app or retry; a half-hydrated cache is never left behind.
 */
export async function hydrateFromCloud(): Promise<void> {
  const client = syncClient()
  if (!client) throw new Error('supabase client unavailable')
  const uid = await liveUid()
  if (!uid) throw new Error('no live session')

  _hydrated.value = false
  const rows: DocRow[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await client
      .from('user_docs')
      .select('collection, doc_id, data, deleted, origin, updated_at')
      .eq('user_id', uid)
      .order('updated_at', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`cloud hydration failed: ${error.message}`)
    for (const r of data ?? []) rows.push(rowFromRecord(r))
    if (!data || data.length < PAGE_SIZE) break
  }
  // Tombstones matter for the watermark but not the working set — cacheApplyRow
  // handles both.
  cacheReplaceAll(rows)
  writeWorkspacesMirror()
  writeSettingsMirror()
  _hydrated.value = true
}

// ---------------------------------------------------------------------------------
// Applying remote changes
// ---------------------------------------------------------------------------------

const PING_BY_COLLECTION: Partial<Record<DocCollection, CrossTabStore>> = {
  widget: 'widgets',
  library: 'library',
  group: 'groups',
  link: 'links'
}

/** Apply pulled rows: cache, mirrors, and the same-tab invalidation pings the
 *  existing stores already listen for. Rows shadowed by pending local writes are
 *  skipped (their flush will overwrite the remote row anyway). */
export function applyRemoteRows(rows: DocRow[]): void {
  if (!rows.length) return
  const touched = new Map<DocCollection, string[]>()
  let layoutTouched = false
  for (const row of rows) {
    if (hasPendingWrite(row.collection, row.docId)) {
      advanceWatermark(row.updatedAt)
      continue
    }
    cacheApplyRow(row)
    if (row.collection === 'workspaces' || row.collection === 'screen') {
      layoutTouched = true
    } else {
      const list = touched.get(row.collection)
      if (list) list.push(row.docId)
      else touched.set(row.collection, [row.docId])
    }
  }

  if (layoutTouched) {
    const blob = writeWorkspacesMirror()
    // In-place adoption in THIS tab; sibling tabs converge through their own feed
    // (each tab holds its own channel), so nothing is posted cross-tab here.
    if (blob && _workspacesAdopter) _workspacesAdopter(blob)
  }

  const settingsKeys = touched.get('settings')
  if (settingsKeys?.length) {
    writeSettingsMirror()
    _settingsApplier?.(settingsKeys)
  }

  for (const [collection, ids] of touched) {
    const ping = PING_BY_COLLECTION[collection]
    if (ping) {
      // Per-id pings for id-keyed reload paths (widgets reload only the touched
      // record); collection-level consumers reload once per batch regardless.
      if (ping === 'widgets') for (const id of ids) emitStoreChangeLocally(ping, id)
      else emitStoreChangeLocally(ping)
    }
    _collectionAppliers.get(collection)?.(ids)
  }
}

/** Pull rows newer than the watermark and apply them. Single-flight; re-runs once
 *  more if requested while in flight (trailing edge). */
async function deltaPull(): Promise<void> {
  if (_pulling) return _pulling
  _pulling = (async () => {
    const client = syncClient()
    if (!client) return
    const uid = await liveUid()
    if (!uid || uid !== _channelUserId) return
    for (;;) {
      let query = client
        .from('user_docs')
        .select('collection, doc_id, data, deleted, origin, updated_at')
        .eq('user_id', uid)
        .order('updated_at', { ascending: true })
        .limit(PAGE_SIZE)
      const mark = watermark()
      if (mark) query = query.gt('updated_at', mark)
      const { data, error } = await query
      if (error || !data) return
      applyRemoteRows(data.map(rowFromRecord))
      if (data.length < PAGE_SIZE) return
    }
  })().finally(() => {
    _pulling = null
  })
  return _pulling
}

function schedulePull(): void {
  if (_pullTimer) return
  _pullTimer = setTimeout(() => {
    _pullTimer = null
    void deltaPull()
  }, EVENT_COALESCE_MS)
}

// ---------------------------------------------------------------------------------
// The realtime feed
// ---------------------------------------------------------------------------------

/** Subscribe the per-user doc feed. Idempotent for the same uid; re-binds when the
 *  uid changes (A→B switches never pass through null). */
export function startDocFeed(userId: string): void {
  if (_channel && _channelUserId === userId) return
  if (_channel) stopDocFeed()
  _stopping = false
  _channelUserId = userId
  subscribeChannel(userId)
  bindExitFlush()
}

function subscribeChannel(userId: string): void {
  const client = syncClient()
  if (!client) return
  _feedStatus.value = 'connecting'
  // Unique topic per subscribe: removeChannel is fire-and-forget, and re-subscribing
  // under an identical topic while the old channel tears down collides (the
  // ++channelSeq idiom used across the app).
  const topic = `user-docs:${userId}:${++_channelSeq}`
  _channel = client
    .channel(topic)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'user_docs', filter: `user_id=eq.${userId}` },
      (payload) => {
        // Payloads are ADVISORY (large rows truncate at the realtime record cap):
        // never consume row data from the event — pull anything newer than the
        // watermark instead. Our own writes only advance the watermark.
        const rec = (payload.new ?? payload.old ?? {}) as { origin?: string; updated_at?: string }
        if (rec.origin === originId()) {
          if (rec.updated_at) advanceWatermark(rec.updated_at)
          return
        }
        schedulePull()
      }
    )
    .subscribe((status) => {
      if (_stopping) return
      if (status === 'SUBSCRIBED') {
        _resubscribeAttempt = 0
        _feedStatus.value = 'live'
        // Gap recovery: anything that changed while we were away (or between
        // hydration and subscription) comes in through the watermark pull.
        void deltaPull()
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        _feedStatus.value = 'offline'
        scheduleResubscribe()
      }
    })
}

function scheduleResubscribe(): void {
  if (_resubscribeTimer || _stopping || !_channelUserId) return
  const delay = RESUBSCRIBE_DELAYS_MS[Math.min(_resubscribeAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
  _resubscribeAttempt++
  _resubscribeTimer = setTimeout(() => {
    _resubscribeTimer = null
    if (_stopping || !_channelUserId) return
    const client = syncClient()
    if (_channel && client) void client.removeChannel(_channel)
    _channel = null
    subscribeChannel(_channelUserId)
  }, delay)
}

export function stopDocFeed(): void {
  _stopping = true
  if (_resubscribeTimer) {
    clearTimeout(_resubscribeTimer)
    _resubscribeTimer = null
  }
  if (_pullTimer) {
    clearTimeout(_pullTimer)
    _pullTimer = null
  }
  const client = syncClient()
  if (_channel && client) void client.removeChannel(_channel)
  _channel = null
  _channelUserId = null
  _resubscribeAttempt = 0
  _feedStatus.value = 'off'
}

// ---------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------

function bindExitFlush(): void {
  if (_exitFlushBound || typeof window === 'undefined') return
  _exitFlushBound = true
  // Best-effort: flush the debounce window when the tab hides/closes. (An upsert in
  // a closing tab can still be cut off — the debounce tiers are short enough that
  // this loses at most a few seconds of telemetry-grade churn.)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushOutbox()
  })
  window.addEventListener('pagehide', () => {
    void flushOutbox()
  })
}

/** Full teardown for logout / privacy-mode activation: stop the feed, drop queued
 *  writes and the cache. Callers flush BEFORE this when the writes must survive. */
export function teardownCloudReplication(): void {
  stopDocFeed()
  clearOutbox()
  cacheClear()
  _hydrated.value = false
}

/** Combined state for UI: live / syncing / offline. */
export function cloudSyncSummary(): 'live' | 'syncing' | 'offline' | 'off' {
  const feed = _feedStatus.value
  if (feed === 'off') return 'off'
  const out = outboxStatus().value
  if (out === 'offline' || feed === 'offline') return 'offline'
  if (out === 'pending' || out === 'flushing' || feed === 'connecting') return 'syncing'
  return 'live'
}

/** Test hook: reset module state between cases. */
export function __resetReplicator(): void {
  stopDocFeed()
  _stopping = false
  _hydrated.value = false
  _workspacesAdopter = null
  _collectionAppliers.clear()
  _settingsApplier = null
  _exitFlushBound = false
}
