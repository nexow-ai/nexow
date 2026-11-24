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
// uid it is bound to and re-subscribes on change (the useAppSignals rebind
// pattern — a bare "already started" guard would leave the channel filtered
// on the previous account forever).

import { ref, type Ref } from 'vue'
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { DocCollection, DocRow } from '~/sync/docTypes'
import { FLUSH_TIER_MS, TREE_DOC_ID, isSettingsDocKey, rowFromRecord, widgetIdOfChild } from '~/sync/docTypes'
import {
  bindBootSnapshot,
  detachBootMutations,
  holdBootSnapshot,
  readBootSnapshot,
  stampBootSnapshot,
  unbindBootSnapshot,
  __resetBootSnapshot
} from '~/sync/bootSnapshot'
import { hydrateProgress, rememberHydrationSize, touchBootActivity, withDeadline } from '~/sync/bootProgress'
import { createLimiter, pullSharded, type ShardQuery } from '~/sync/shardedPull'
import {
  cacheApplyRow,
  cacheDelete,
  cacheEntries,
  cacheGet,
  cacheHas,
  cacheReplaceAll,
  cacheLoadSnapshot,
  cacheSet,
  cacheClear,
  watermark,
  advanceWatermark
} from '~/sync/cache'
import {
  flushOutbox,
  clearOutbox,
  hasPendingWrite,
  onOutboxFlushed,
  originId,
  applyHeadPatch,
  outboxJournalHealth,
  outboxStatus,
  pendingHeadPatch,
  pendingWrites,
  replayJournal,
  replayOverflowJournal
} from '~/sync/outbox'
import { syncClient, liveUid, uid as sessionUid } from '~/sync/session'
import { LAZY_CHILD_COLLECTIONS, isLazyCollection, setLazyResidency, shouldApplyLazyRow } from '~/sync/residency'
import { armDeferredHydration, releaseDeferredHydration, setDeferredHydrator } from '~/sync/hydrationGate'
import { assembleWorkspacesBlob, type WorkspacesBlob, type WorkspaceTreeDoc } from '~/sync/shred'
import { withMirrorSuppressed, WORKSPACES_KEY } from '~/sync/localMirror'
import { stopLayoutSync } from '~/sync/layoutSync'
import { onWake } from '~/sync/wake'
import { emitStoreChangeLocally, type CrossTabStore } from '~/utils/persistence/crossTab'
import { safeLocalSet } from '~/utils/persistence/safeStorage'

const WORKSPACES_MIRROR_KEY = WORKSPACES_KEY
const PAGE_SIZE = 500
const EVENT_COALESCE_MS = 150
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]
/** updated_at is transaction-START time: a write that commits slowly can land BELOW
 *  a watermark another (faster) write already advanced. Delta pulls therefore look
 *  back this far behind the watermark; re-applies are idempotent (and no-op rows are
 *  skipped in applyRemoteRows). */
const WATERMARK_SKEW_MS = 30_000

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
let _pullAgain = false
let _pullRetryTimer: ReturnType<typeof setTimeout> | null = null
let _pullRetryAttempt = 0
let _exitFlushBound = false
/** True once the deferred half of the boot hydration landed for this account. */
let _deferredHydrated = false
let _deferredPull: Promise<void> | null = null
let _deferredPullUid: string | null = null
/**
 * Docs whose remote row we declined to apply because a local write was still queued for
 * them (the pending-writes shadow), keyed `collection\0docId`.
 *
 * The shadow itself is right — a local edit should beat a realtime echo — but "skip" was
 * implemented as "forget", while the watermark advanced past the row regardless (it is a
 * single high-water mark, so other rows in the same batch push it forward anyway). Once
 * the skipped row fell outside the 30s skew window it could never be re-fetched. If the
 * local write then failed to flush — an offline device retries with capped backoff
 * forever — the doc was stuck: the remote content discarded, the local content never
 * landing, and no path back to convergence short of a full reload.
 *
 * Parking the key means we can go and re-read the authoritative row the moment our own
 * write clears. Bounded, because it only ever holds docs this tab wrote concurrently.
 */
const _deferred = new Set<string>()

/** The parked ids, on disk. They used to live only in memory: a tab killed while a local write
 *  was still pending forgot which remote rows it had skipped, the watermark had already moved
 *  past them, and the next boot never re-fetched them: a device that stayed on the old copy of
 *  a doc for good. Per account ('nexow-sync-' prefix keeps it out of backups). */
const DEFERRED_KEY = 'nexow-sync-deferred'
const DEFERRED_MAX = 2_000

function persistDeferred(userId: string | null): void {
  if (typeof localStorage === 'undefined' || !userId) return
  try {
    if (!_deferred.size) localStorage.removeItem(DEFERRED_KEY)
    else localStorage.setItem(DEFERRED_KEY, JSON.stringify({ uid: userId, keys: [..._deferred].slice(-DEFERRED_MAX) }))
  } catch { /* a full quota only costs the next boot a re-read it would not have had */ }
}

/** Boot: re-park what the previous tab had parked, then go and read it (journal replay has
 *  already re-registered any write that is still pending, and those stay parked). */
function restoreDeferred(userId: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    const parsed = JSON.parse(localStorage.getItem(DEFERRED_KEY) ?? 'null') as { uid?: string, keys?: unknown } | null
    if (!parsed || parsed.uid !== userId || !Array.isArray(parsed.keys)) return
    for (const key of parsed.keys) if (typeof key === 'string' && key.includes('\0')) _deferred.add(key)
  } catch { return }
  if (_deferred.size) void rereadDeferred()
}
let _unbindFlushListener: (() => void) | null = null
let _unbindWake: (() => void) | null = null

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

/** Hand a cloud blob to the registered adopter — the layoutSync module's entry
 *  point into the same in-place adoption path remote doc rows use. */
export function adoptWorkspacesBlob(blob: WorkspacesBlob): void {
  _workspacesAdopter?.(blob)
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
      // Write only. The `else` branch here used to `removeItem` this key — and since the
      // workspace_layouts cutover NOTHING writes the legacy 'workspaces'/'screen'
      // collections any more, so `blob` is null for every post-cutover account and this
      // ran on EVERY cloud boot. The key it deleted is the same one useDashboards reads
      // at boot and layoutSync seeds a missing cloud row from
      // (WORKSPACES_MIRROR_KEY === WORKSPACES_KEY). On the happy path adoptRemote wrote
      // it back a moment later and hid the damage; when the workspace_layouts fetch
      // failed, the device was left with no layout anywhere and booted an empty canvas.
      //
      // A null blob means "the legacy collections have nothing to say", which is not the
      // same as "this user has no layout" — so it must be a no-op, never a delete. The
      // authoritative home owns this key's lifecycle now (layoutSync.cacheLocally).
      //
      // And SEED-ONLY, never overwrite: for an account with pre-cutover rows, the legacy
      // assembly is frozen at cutover time. Rewriting an EXISTING warm-boot cache with it
      // (every hydration and every delta pull touching a legacy row used to) hands the
      // next boot an ancient tree, which the boot then pushes back into the authoritative
      // row under a fresh rev — long-deleted widgets resurrecting account-wide, current
      // screens clobbered. An absent key (fresh device, pre-cutover first boot) is the
      // one case the legacy assembly is FOR: the seed the first layout row cuts over from.
      if (blob && !localStorage.getItem(WORKSPACES_MIRROR_KEY)) {
        safeLocalSet(WORKSPACES_MIRROR_KEY, JSON.stringify(blob))
      }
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
    // Only durable inventory keys — leftover cloud rows for keys that left the
    // inventory (e.g. nexow-toolbar-pos, now device-local) must not clobber the
    // device's own value. Unknown future keys stay inert until this build knows them.
    if (!isSettingsDocKey(key)) continue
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
 * Fetch every row with updated_at > `sinceExclusive` ('' = everything), tie-safely.
 *
 * Pagination is KEYSET on updated_at (never OFFSET): rows written in one batched
 * upsert all share one trigger timestamp, so an equal-timestamp group straddling a
 * page boundary — or a row whose updated_at is bumped between page fetches — would
 * make an offset scan silently skip docs. When a page comes back full, the next page
 * re-queries with gte(last updated_at): the whole tie group is re-read instead of
 * skipped, and the per-key map keeps the newest copy of any row seen twice.
 * (collection, doc_id) tiebreak ordering keeps pages deterministic.
 *
 * `scope` narrows the pull to (or away from) a set of collections — the two halves
 * of the split boot hydration below. It never applies to delta pulls: a partial
 * delta would advance the watermark past rows it declined to read.
 *
 * Returns null on a query failure OR when a single tie group fills a whole page
 * (no cursor progress is possible; callers retry / surface the error).
 */
async function fetchRowsSince(
  client: SupabaseClient,
  uid: string,
  sinceExclusive: string,
  scope?: {
    only?: readonly DocCollection[]
    except?: readonly DocCollection[]
    /** Called with each page's row count as it lands — the boot's progress bar. */
    onPage?: (rows: number) => void
    /** Boot pulls — the full pull and the snapshot delta — retry a dropped page.
     *  The live feed's delta leaves this unset (it has its own backoff), so one
     *  failure there still means "not settled". */
    attempts?: number
    /** Hand each page to the caller and keep nothing: for a scan whose rows are mostly
     *  discarded (the lazy collections), memory stays one page deep. Returns [] when set. */
    onRows?: (rows: DocRow[]) => void
  }
): Promise<DocRow[] | null> {
  const byKey = new Map<string, DocRow>()
  let cursor = sinceExclusive
  let inclusive = false
  const attempts = scope?.attempts ?? 1
  for (;;) {
    const page = await fetchPage(client, uid, cursor, inclusive, scope, attempts)
    if (!page) return null
    if (scope?.onRows) scope.onRows(page.map((r) => rowFromRecord(r)))
    else {
      for (const r of page) {
        const row = rowFromRecord(r)
        byKey.set(`${row.collection}\0${row.docId}`, row)
      }
    }
    scope?.onPage?.(page.length)
    if (page.length < PAGE_SIZE) return [...byKey.values()]
    const last = (page[page.length - 1] as { updated_at: string }).updated_at
    if (inclusive && last === cursor) return null // a ≥PAGE_SIZE tie group — cannot advance
    cursor = last
    inclusive = true
  }
}

type PageRecord = Parameters<typeof rowFromRecord>[0]

/** One keyset page, retried when the boot asked for it. A hung request (the mobile
 *  failure where fetch never resolves) counts as a miss once the deadline passes,
 *  so the boot can fall through to the device snapshot instead of sitting on the
 *  splash until the OS finally kills the socket. */
async function fetchPage(
  client: SupabaseClient,
  uid: string,
  cursor: string,
  inclusive: boolean,
  scope: { only?: readonly DocCollection[]; except?: readonly DocCollection[] } | undefined,
  attempts: number,
  /** The sharded boot scan's slice: an EXCLUSIVE upper bound, newest-first order (the max
   *  probe), a row limit other than a full page (the one-row probes), and live rows only
   *  (the slice pages — see pullAllRows). */
  slice?: { to?: string; descending?: boolean; limit?: number; liveOnly?: boolean }
): Promise<PageRecord[] | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) {
      touchBootActivity()
      await new Promise((r) => setTimeout(r, BOOT_PAGE_RETRY_MS))
    }
    try {
      let query = client
        .from('user_docs')
        .select('collection, doc_id, data, deleted, origin, updated_at')
        .eq('user_id', uid)
        .order('updated_at', { ascending: !slice?.descending })
        .order('collection', { ascending: !slice?.descending })
        .order('doc_id', { ascending: !slice?.descending })
        .limit(slice?.limit ?? PAGE_SIZE)
      if (scope?.only) query = query.in('collection', scope.only as string[])
      if (scope?.except) query = query.not('collection', 'in', `(${scope.except.join(',')})`)
      if (cursor) query = inclusive ? query.gte('updated_at', cursor) : query.gt('updated_at', cursor)
      if (slice?.to) query = query.lt('updated_at', slice.to)
      if (slice?.liveOnly) query = query.eq('deleted', false)
      const pending = query as unknown as Promise<{ data: PageRecord[] | null; error: { message: string } | null }>
      // Only the boot's retried pulls take a deadline. A delta pull's caller has
      // its own backoff, and a deadline there would race tests (and real gap
      // recovery) that intentionally hold a select open.
      const { data, error } = attempts > 1
        ? await withDeadline(pending, BOOT_PAGE_TIMEOUT_MS, 'cloud page timed out')
        : await pending
      if (!error && data) return data
    } catch {
      /* timeout or a thrown network error — the next attempt, or give up */
    }
  }
  return null
}

/** How many boot page requests may be in flight at once, across every stream. Wide enough
 *  to hide the round trip, narrow enough not to queue behind the pooler. */
const BOOT_PULL_CONCURRENCY = 6

/**
 * A full pull of `only`, scanned in parallel time slices (see ~/sync/shardedPull), with the
 * serial keyset scan as the safety net: if ANY slice fails the sharded pull is discarded
 * and the proven scan runs instead, so the fast path can cost time on a bad day but can
 * never cost a row. Every page — probes and slices alike — goes through fetchPage, so the
 * boot's per-page retry and deadline apply to all of them.
 *
 * LIVE ROWS ONLY. A long-lived account is mostly tombstones (one row per deleted doc, kept
 * forever so an offline device learns of the delete): on the account that prompted this,
 * 62,826 of 75,469 rows, nearly all of them pruned `ctx.store` samples — 150 serial requests
 * to download rows a fresh cache throws away. The slice pages therefore ask for
 * `deleted = false` only. What that skips is exactly the set a fresh cache does not need;
 * what it could MISS is a change made while the scan was running (a doc deleted after its
 * live copy was read keeps that stale copy, and its tombstone can sit below the watermark),
 * so every stream ends with ONE catch-up read, tombstones included, from the high-water mark
 * the unfiltered probe took before any page was read — and the newer copy of each key wins.
 * That is the same delta the snapshot boot and the live feed already rely on, over a window
 * of seconds. A failed catch-up discards the sharded result like a failed slice does.
 */
async function pullAllRows(
  client: SupabaseClient,
  uid: string,
  only: readonly DocCollection[],
  opts: { limiter: ReturnType<typeof createLimiter>; onPage: (n: number) => void; attempts: number }
): Promise<DocRow[] | null> {
  const scope = { only }
  const sharded = await pullSharded<PageRecord>(
    (q: ShardQuery) =>
      fetchPage(client, uid, q.from, q.fromInclusive, scope, opts.attempts, {
        to: q.to,
        descending: q.descending,
        limit: q.limit,
        liveOnly: q.liveOnly
      }),
    { pageSize: PAGE_SIZE, limiter: opts.limiter, onPage: opts.onPage, liveOnlyPages: true }
  )
  // `since` is '' for an unreadable timestamp, which must not read as "nothing to catch up
  // on": only an EMPTY table (high === '') has nothing to catch up on.
  const since = sharded?.high ? skewedSince(sharded.high) : ''
  if (sharded && (!sharded.high || since)) {
    const catchUp = since
      ? await fetchRowsSince(client, uid, since, { only, attempts: opts.attempts })
      : []
    if (catchUp) {
      const merged = new Map<string, DocRow>()
      for (const rec of sharded.rows.values()) {
        const row = rowFromRecord(rec)
        merged.set(`${row.collection}\0${row.docId}`, row)
      }
      // Newest wins, whichever way round they arrived: a tombstone beats the stale live
      // copy the scan read, and a live row the scan missed is added.
      for (const row of catchUp) {
        const key = `${row.collection}\0${row.docId}`
        const have = merged.get(key)
        if (!have || row.updatedAt >= have.updatedAt) merged.set(key, row)
      }
      return [...merged.values()]
    }
  }
  // The sharded pull or its catch-up failed: the proven, unfiltered serial scan.
  return fetchRowsSince(client, uid, '', { only, attempts: opts.attempts })
}

/**
 * Re-read the docs whose remote rows we deferred behind a local write (see `_deferred`),
 * now that the write has flushed. Targeted by (collection, doc_id) rather than by
 * watermark, because the watermark has long since moved past them.
 *
 * Anything still shadowed by a NEWER local write stays parked for the next round.
 */
async function rereadDeferred(): Promise<void> {
  if (!_deferred.size) return
  const client = syncClient()
  if (!client) return
  const uid = await liveUid()
  if (!uid) return

  const keys = [..._deferred]
  const rows: DocRow[] = []
  for (const key of keys) {
    const sep = key.indexOf('\0')
    if (sep < 0) {
      _deferred.delete(key)
      continue
    }
    const collection = key.slice(0, sep) as DocCollection
    const docId = key.slice(sep + 1)
    // Still being written locally — leave it parked; the next flush retries.
    if (hasPendingWrite(collection, docId)) continue
    _deferred.delete(key)
    const { data, error } = await client
      .from('user_docs')
      .select('collection, doc_id, data, deleted, origin, updated_at')
      .eq('user_id', uid)
      .eq('collection', collection)
      .eq('doc_id', docId)
      .maybeSingle()
    if (error) {
      // Re-park and try again after the next flush rather than losing the deferral.
      _deferred.add(key)
      continue
    }
    if (data) rows.push(rowFromRecord(data as Parameters<typeof rowFromRecord>[0]))
  }
  // applyRemoteRows no-ops rows identical to the cache, so a doc our own write already
  // won costs nothing here.
  if (rows.length) applyRemoteRows(rows)
  persistDeferred(uid)
}

/**
 * Collections held back from the boot pull and fetched right after the workspace is
 * up (hydrateDeferredCollections).
 *
 * The boot used to download EVERY doc of the account before the canvas could paint,
 * and these four are the ones nothing on that first frame reads:
 *
 *   thumbnail  base64 JPEG previews — read by loadThumbnails() when a panel opens
 *   usage      one row per AI call, append-only and unbounded — the Usage panel
 *   notice     one row per platform notice, append-only — Account → Notices
 *   copilot    whole assistant transcripts — read when the Copilot panel opens
 *
 * They are also the four heaviest-per-byte collections that grow forever, so on a
 * long-lived account they dominate the boot payload while contributing nothing to
 * time-to-canvas. Each has a registered collection applier (or loads on open), so
 * landing them a moment later refreshes their UI exactly like a remote change does.
 *
 * NOT deferrable, and the attempt is worth recording. 'widget-version' and
 * 'widget-chat' ARE the biggest payload, and the first frame needs only one version
 * per widget — so a 2026-09-04 pass deferred them and fetched the active versions by
 * id instead. That fetch cannot be made reliable: the doc ids are `<uuid>:<uuid>`, so
 * a PostgREST `in.(…)` list of them runs to several KB of URL and is refused or
 * truncated by the edge well before the page size is reached. A widget whose active
 * version did not come back renders an EMPTY BOX, and the failure is per-chunk and
 * silent. Deferring them also needs a fallback for every head with no activeVersionId
 * (assembleRecord's newest-version path), which by construction has nothing to fall
 * back to while the versions are absent.
 *
 * If this is attempted again it needs a server-side surface — a view or an RPC that
 * returns "the active version of every widget for this user" in one round trip —
 * not a client-built id list. 'state'/'widget-data' are read as the runtime mounts,
 * so deferring those boots widgets with empty state.
 */
export const DEFERRED_HYDRATION_COLLECTIONS: readonly DocCollection[] = [
  'thumbnail',
  'usage',
  'notice',
  'copilot'
]

/** How many docs a hydration pulled, for the boot trace. */
export interface HydrationStats {
  rows: number
  /** Set when the cache was seeded from the device snapshot: how many rows the server
   *  had to send on top of it. Absent for a full pull. */
  delta?: number
  /** The cloud never answered and the workspace was opened from the device snapshot.
   *  The doc feed's own retry pulls whatever was missed once the network is back. */
  offline?: boolean
}

/**
 * A boot page gets one retry. Mobile radios drop the first request of a cold open
 * ("Load failed") and sometimes never answer it at all; the live feed already
 * retries on its own backoff and must not pay this delay on every delta.
 */
export const BOOT_PAGE_ATTEMPTS = 2
const BOOT_PAGE_TIMEOUT_MS = 20_000
const BOOT_PAGE_RETRY_MS = 600

/** The caller started a newer boot (Try again, a superseded hang). Mutations from
 *  the attempt it replaced must not land on top of the new one. */
export class HydrationSuperseded extends Error {
  constructor() {
    super('hydration superseded')
    this.name = 'HydrationSuperseded'
  }
}

/**
 * The boot pull, split into streams that run CONCURRENTLY.
 *
 * Keyset pagination is serial by construction — each page's cursor comes out of the
 * one before it — so one pull over everything costs the sum of its pages, and on an
 * account with any history most of those pages are widget code. Splitting by
 * collection makes the boot cost the SLOWEST stream instead of the sum of all three:
 * 'widget-version' (bulk: every version's full source) and 'widget-chat' (count:
 * every message ever sent) are the two that grow without bound, and everything the
 * layout actually needs is in the third, which finishes first.
 *
 * Safe to split precisely because the partitions are disjoint by collection: each
 * one is the same complete, tie-safe keyset scan it was before, no key can appear in
 * two of them, and the watermark is the max over the union either way.
 */
// No longer a boot stream: widget versions, chat and data load per widget (see ~/sync/residency).

/** Every collection the boot pulls (and the snapshot holds), heavy or not. */
function bootCollections(): DocCollection[] {
  return (Object.keys(FLUSH_TIER_MS) as DocCollection[]).filter(
    (c) => !DEFERRED_HYDRATION_COLLECTIONS.includes(c) && !isLazyCollection(c)
  )
}

/** Everything the boot pulls that isn't one of the two heavy streams. FLUSH_TIER_MS
 *  is the registry of every collection, so a new one joins this stream by default —
 *  the conservative side: it is pulled, not silently skipped. */
function lightBootCollections(): DocCollection[] {
  return bootCollections()
}

/**
 * Boot hydration: pull the docs the app needs to mount, clean-replace the cache,
 * rewrite the localStorage mirrors. Called on boot and on account switch, BEFORE the
 * workspace mounts / rehydrates. Throws on failure — the caller decides whether to
 * gate the app or retry; a half-hydrated cache is never left behind.
 *
 * The DEFERRED_HYDRATION_COLLECTIONS are not in it; the caller kicks off
 * hydrateDeferredCollections() once the app is up.
 */
/** So an older attempt's `finally` cannot release the hold a newer attempt just took. */
let _hydrateEpoch = 0

export async function hydrateFromCloud(opts?: {
  stillCurrent?: () => boolean
  offlineSnapshot?: boolean
}): Promise<HydrationStats> {
  const client = syncClient()
  if (!client) throw new Error('supabase client unavailable')
  const uid = await liveUid()
  if (!uid) throw new Error('no live session')
  const allowOffline = opts?.offlineSnapshot !== false
  const ensureCurrent = () => {
    if (opts?.stillCurrent && !opts.stillCurrent()) throw new HydrationSuperseded()
  }

  _hydrated.value = false
  _deferredHydrated = false
  // From here on this cache holds the small collections only; a widget's versions, chat and
  // data are fetched when it is first touched (~/sync/residency).
  setLazyResidency(true)
  // Every page of every stream feeds one running total, which is what the splash's
  // progress bar reads (against the previous boot's count — see ~/sync/bootProgress).
  let pulled = 0
  const onPage = (n: number) => {
    pulled += n
    hydrateProgress(pulled)
  }
  // The device snapshot first (see ~/sync/bootSnapshot): when one is on hand the boot is a
  // local read plus a delta pull instead of the account's whole history. Bound BEFORE the
  // cache is touched, so a snapshot-seeded boot keeps it current and a full pull below
  // rebuilds it. A failed delta falls through to the full pull. If that fails too
  // and a snapshot is on hand, the boot opens from it rather than the error screen.
  bindBootSnapshot(uid, {
    excluded: [...DEFERRED_HYDRATION_COLLECTIONS, ...LAZY_CHILD_COLLECTIONS],
    watermark
  })
  // Held until the seed is in the cache: a flush during the pull would write edits
  // that cacheLoadSnapshot is about to discard, and a second bindBootSnapshot would
  // drop the ones still queued. They are replayed on top of the seed instead.
  // Released in finally so a failed pull cannot leave writes frozen.
  const epoch = ++_hydrateEpoch
  holdBootSnapshot(true)
  try {
    const snap = await readBootSnapshot(uid)
    const bootPull = { attempts: BOOT_PAGE_ATTEMPTS }
    // Edits that landed while the pull was in flight win over the seed and the
    // delta, the same way a pending outbox write shadows a remote row. Replayed
    // LAST so a page that arrived in the same window cannot clobber them.
    const replayPending = (pending: ReturnType<typeof detachBootMutations>) => {
      for (const op of pending) {
        if ('del' in op) cacheDelete(op.c, op.id)
        else cacheSet(op.c, op.id, op.data)
      }
    }
    if (snap) {
      const delta = await fetchRowsSince(client, uid, skewedSince(snap.watermark), {
        only: bootCollections(),
        onPage,
        ...bootPull
      })
      if (delta) {
        ensureCurrent()
        const pending = detachBootMutations()
        cacheLoadSnapshot(snap.entries, snap.watermark)
        stampBootSnapshot(snap.builtAt)
        for (const row of delta) cacheApplyRow(row)
        replayPending(pending)
        const total = snap.entries.length + delta.filter((r) => !r.deleted).length
        rememberHydrationSize(total)
        return finishHydration(uid, { rows: total, delta: delta.length })
      }
      // The delta failed: don't trust a half-known state, fall through to the full pull.
      console.info('[nexow] snapshot delta failed — falling back to a full pull')
    }
    // The three collection streams share ONE request budget and each is itself scanned in
    // parallel time slices, so the cold boot is no longer the length of the biggest
    // collection's serial page chain (~150 round trips on a 74k-doc account).
    const pull = { limiter: createLimiter(BOOT_PULL_CONCURRENCY), onPage, attempts: BOOT_PAGE_ATTEMPTS }
    const streams = await Promise.all([pullAllRows(client, uid, lightBootCollections(), pull)])
    ensureCurrent()
    // One failed stream fails the hydration, exactly as one failed page always has: a
    // half-hydrated cache is never left behind — unless this device already has a
    // complete snapshot. That copy is the workspace, and the doc feed catches up
    // when the network does. A phone whose radio is still waking up used to land
    // on the error screen here, on every cold open.
    if (streams.some((part) => !part)) {
      if (allowOffline && snap) {
        console.info('[nexow] cloud hydration failed — opening from the device snapshot')
        const pending = detachBootMutations()
        cacheLoadSnapshot(snap.entries, snap.watermark)
        stampBootSnapshot(snap.builtAt)
        replayPending(pending)
        rememberHydrationSize(snap.entries.length)
        return finishHydration(uid, { rows: snap.entries.length, offline: true })
      }
      throw new Error('cloud hydration failed')
    }
    const rows = (streams as DocRow[][]).flat()
    // "Docs" means LIVE docs: the pull skips the tombstones, and the progress bar's next
    // boot reads this against the live rows its pages count.
    const live = rows.reduce((n, r) => n + (r.deleted ? 0 : 1), 0)
    rememberHydrationSize(live)
    // Tombstones matter for the watermark but not the working set — cacheApplyRow
    // handles both. reset() inside cacheReplaceAll drops the snapshot queue and
    // rebuilds it from the rows it applies, so detach first. Those ops are local
    // edits from the pull window (the delta that just failed, or this full pull),
    // not server state — replaying after the replace is what keeps them.
    const pending = detachBootMutations()
    cacheReplaceAll(rows)
    replayPending(pending)
    return finishHydration(uid, { rows: live })
  } finally {
    if (epoch === _hydrateEpoch) holdBootSnapshot(false)
  }
}

/** The steps both boot paths share once the cache is filled. */
function finishHydration(uid: string, stats: HydrationStats): HydrationStats {
  writeWorkspacesMirror()
  writeSettingsMirror()
  _hydrated.value = true

  // Recover writes a previous tab queued but never flushed (it was closed or killed
  // inside its debounce window). Done AFTER cacheReplaceAll, so the replayed writes are
  // re-applied on top of the freshly hydrated cloud state rather than being wiped by it,
  // and the docs they touch are shadowed until they land.
  const replayed = replayJournal(uid)
  if (replayed) console.info(`[nexow] recovered ${replayed} unflushed write(s) from the previous session`)
  restoreDeferred(uid)
  // A bulk save can overflow localStorage; its journal then lives in IndexedDB (async to read).
  void replayOverflowJournal(uid).then((n) => {
    if (n) console.info(`[nexow] recovered ${n} unflushed write(s) from the overflow journal`)
  })
  // Shut the gate: from here until the deferred pull lands, "not in the cache" does not
  // mean "does not exist" (see ~/sync/hydrationGate). Armed only on the SUCCESS path —
  // a hydration that threw leaves the gate open, so a boot that failed can never leave
  // a caller waiting on a pull that is not going to be started.
  armDeferredHydration()
  return stats
}

/**
 * The other half: pull DEFERRED_HYDRATION_COLLECTIONS and fold them into the live
 * cache. Never awaited by the boot — call it once the workspace is mounted.
 *
 * Applied through applyRemoteRows (not cacheReplaceAll, which would wipe the boot
 * hydration), so each collection's registered applier refreshes its UI the same way
 * a remote change does, and the watermark ends up where a full pull would have left
 * it. Retries on a capped backoff: these rows arriving late is invisible, but never
 * arriving would leave the Usage/Notices/Copilot surfaces looking empty for the
 * session. Every write path in these collections is per-doc, so a window where they
 * are absent can drop nothing.
 */
/** Let anything that waits on the hydration gate start this pull itself, without an
 *  import edge back into the replicator (see ~/sync/hydrationGate). */
setDeferredHydrator(() => hydrateDeferredCollections())

export async function hydrateDeferredCollections(): Promise<void> {
  if (_deferredHydrated) return
  const uidAtStart = _channelUserId
  // Keyed by account, not just "in flight": a switch during a backoff sleep leaves
  // the outgoing account's pull pending, and handing that promise to the incoming
  // account would resolve as soon as it bails on its own uid guard — with nothing
  // pulled. The stale pull is left to expire on its own.
  if (_deferredPull && _deferredPullUid === uidAtStart) return _deferredPull
  _deferredPullUid = uidAtStart
  _deferredPull = (async () => {
    for (let attempt = 0; ; attempt++) {
      const client = syncClient()
      const uid = await liveUid()
      // The account moved on (switch / sign-out) — its own hydration owns this now.
      if (!client || !uid || (uidAtStart && uid !== uidAtStart)) return
      const rows = await fetchRowsSince(client, uid, '', { only: DEFERRED_HYDRATION_COLLECTIONS })
      if (rows) {
        applyRemoteRows(rows)
        _deferredHydrated = true
        return
      }
      if (attempt >= RESUBSCRIBE_DELAYS_MS.length - 1) {
        console.warn('[nexow] could not load previews, usage and notices — they will fill in on the next sync')
        return
      }
      await new Promise((r) => setTimeout(r, RESUBSCRIBE_DELAYS_MS[attempt]!))
    }
  })().finally(() => {
    if (_deferredPullUid === uidAtStart) _deferredPull = null
    // Landed, or given up after the capped retries — either way nobody should keep
    // waiting on it. A caller blocked forever is worse than one reading a cache that
    // is merely incomplete.
    releaseDeferredHydration()
  })
  return _deferredPull
}

// ---------------------------------------------------------------------------------
// Applying remote changes
// ---------------------------------------------------------------------------------

const PING_BY_COLLECTION: Partial<Record<DocCollection, CrossTabStore>> = {
  widget: 'widgets',
  library: 'library',
  group: 'groups',
  link: 'links',
  attachment: 'attachments',
  'screen-lib': 'screen-lib',
  'workspace-lib': 'workspace-lib'
}

/** Apply pulled rows: cache, mirrors, and the same-tab invalidation pings the
 *  existing stores already listen for. Rows shadowed by pending local writes are
 *  skipped (their flush will overwrite the remote row anyway). */
export function applyRemoteRows(rows: DocRow[]): void {
  if (!rows.length) return
  const touched = new Map<DocCollection, string[]>()
  let layoutTouched = false
  let parkedAny = false
  for (const row of rows) {
    // A version / message / data row of a widget that is not in memory: nothing to update, the
    // widget is read fresh from the server when it is opened (see ~/sync/residency).
    if (!shouldApplyLazyRow(row.collection, row.docId, row.deleted)) {
      advanceWatermark(row.updatedAt)
      continue
    }
    // A widget head with only a field PATCH pending is not shadowed: the remote head is applied
    // and the patch laid back on top (below). Skipping it, as a pending WHOLE write is skipped,
    // is how a device kept an old head, and an old active-version pointer, indefinitely.
    const pendingPatch = row.collection === 'widget' && !row.deleted ? pendingHeadPatch('widget', row.docId) : null
    if (!pendingPatch && hasPendingWrite(row.collection, row.docId)) {
      // The local write wins for now — but REMEMBER this doc. The watermark still has to
      // advance (it is a single high-water mark; later rows in this very batch would push
      // it past this row anyway), so "skip" used to mean "never seen again": once the row
      // aged past the 30s skew window it was never re-fetched, and if the local write then
      // failed to flush — an offline device retries with capped backoff indefinitely — the
      // doc was permanently divergent on this device, with the remote content discarded
      // and the stale local content never landing. Parking it means we re-read the
      // authoritative row as soon as our own write clears.
      _deferred.add(`${row.collection}\0${row.docId}`)
      parkedAny = true
      advanceWatermark(row.updatedAt)
      continue
    }
    // No-op rows only advance the watermark: the skew-overlap pull re-reads recent
    // rows (including this tab's own flushed writes), and re-pinging stores with
    // identical data would churn reloads — and re-arm settings persist watchers,
    // whose echo the localMirror value-compare then has to break.
    if (row.deleted ? !cacheHas(row.collection, row.docId)
      : cacheHas(row.collection, row.docId)
        && JSON.stringify(cacheGet(row.collection, row.docId)) === JSON.stringify(row.data)) {
      advanceWatermark(row.updatedAt)
      continue
    }
    cacheApplyRow(row)
    if (pendingPatch) {
      cacheSet('widget', row.docId, applyHeadPatch(cacheGet<Record<string, unknown>>('widget', row.docId), pendingPatch))
    }
    if (row.collection === 'workspaces' || row.collection === 'screen') {
      layoutTouched = true
    } else {
      const list = touched.get(row.collection)
      if (list) list.push(row.docId)
      else touched.set(row.collection, [row.docId])
    }
  }

  if (parkedAny) persistDeferred(sessionUid())

  if (layoutTouched) {
    // Refresh the warm-boot mirror from the legacy collections, but DO NOT adopt them
    // into the live canvas.
    //
    // `workspaces`/`screen` are pre-cutover rows: the authoritative layout home is
    // public.workspace_layouts (see layoutSync). They are still WRITTEN today — by the
    // first-boot legacy migration (shred.bundleToDocs) and by privacy-mode deactivation
    // — so adopting them fed a stale, pre-cutover tree into useDashboards, which then
    // pushed it straight into the authoritative row and clobbered the real layout
    // ACCOUNT-WIDE. One device finishing a privacy→cloud move was enough to reset
    // everyone's canvas. Two writers for one reactive tree is the bug; the dedicated
    // table wins, and these rows are now inert legacy data.
    writeWorkspacesMirror()
  }

  const settingsKeys = touched.get('settings')
  if (settingsKeys?.length) {
    writeSettingsMirror()
    // Only ping stores for keys still in the inventory — a leftover cloud row for a
    // now-device-local key (toolbar tray position) must not look like a live apply.
    const durable = settingsKeys.filter(isSettingsDocKey)
    if (durable.length) _settingsApplier?.(durable)
  }

  // A widget is replicated as a head + per-version + per-message docs, but every consumer
  // thinks in whole widgets. Fold the child collections onto their owning widget id so a
  // remote version or chat message invalidates that widget exactly as a head change does —
  // otherwise the collections that actually carry the conversation would fan out to
  // nothing, and cross-device visibility (the thing the split exists to make work) would
  // silently depend on the head happening to change too.
  for (const child of ['widget-version', 'widget-chat', 'widget-data'] as const) {
    const childIds = touched.get(child)
    if (!childIds?.length) continue
    const owners = touched.get('widget') ?? []
    for (const docId of childIds) {
      const owner = widgetIdOfChild(docId)
      if (owner && !owners.includes(owner)) owners.push(owner)
    }
    if (owners.length) touched.set('widget', owners)
    touched.delete(child)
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

/** The watermark minus the skew window, as the delta pull's strict-gt cursor. */
function skewedSince(mark: string): string {
  const t = Date.parse(mark)
  if (Number.isNaN(t)) return ''
  return new Date(t - WATERMARK_SKEW_MS).toISOString()
}

async function pullOnce(): Promise<boolean> {
  const client = syncClient()
  if (!client) return true
  const uid = await liveUid()
  if (!uid || uid !== _channelUserId) return true
  const mark = watermark()
  const since = mark ? skewedSince(mark) : ''
  const rows = await fetchRowsSince(client, uid, since, { except: LAZY_CHILD_COLLECTIONS })
  // A failed fetch is NOT settled: the event that scheduled this pull announced a row
  // we have not seen, and without a retry that row stays invisible until the next
  // foreign event happens along (which on a quiet account can be never).
  if (!rows) return false
  // ONE apply for the whole pull. Applying page-by-page let a tree doc land before
  // the screen docs it references: the adopter then handed useDashboards a blob
  // missing those screens, and its debounced persist DIFFED and UPSERTED the
  // screen-less tree back to the cloud — permanently orphaning the screens on every
  // device. Buffering the pull means the cache is complete before anything fans out.
  applyRemoteRows(rows)
  // The lazy collections (versions, chat, data) are streamed page by page: only the widgets
  // held in memory keep a row, so a long absence can't stage the whole account's backlog.
  const lazy = await fetchRowsSince(client, uid, since, { only: LAZY_CHILD_COLLECTIONS, onRows: applyRemoteRows })
  return !!lazy
}

/** Pull rows newer than the watermark (minus skew) and apply them. Single-flight;
 *  a request that arrives while a pull's query is already on the wire re-runs the
 *  pull once it settles (trailing edge) — coalescing it into nothing would drop the
 *  row the newest event announced. A pull whose fetch FAILED retries on a capped
 *  backoff — a single dropped request must not strand the rows it was announcing. */
async function deltaPull(): Promise<void> {
  if (_pulling) {
    _pullAgain = true
    return _pulling
  }
  _pulling = (async () => {
    let ok = true
    do {
      _pullAgain = false
      ok = (await pullOnce()) && ok
    } while (_pullAgain)
    if (ok) {
      _pullRetryAttempt = 0
      if (_pullRetryTimer) {
        clearTimeout(_pullRetryTimer)
        _pullRetryTimer = null
      }
    } else {
      schedulePullRetry()
    }
  })().finally(() => {
    _pulling = null
  })
  return _pulling
}

function schedulePullRetry(): void {
  if (_pullRetryTimer || _stopping || !_channelUserId) return
  const delay = RESUBSCRIBE_DELAYS_MS[Math.min(_pullRetryAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
  _pullRetryAttempt++
  _pullRetryTimer = setTimeout(() => {
    _pullRetryTimer = null
    void deltaPull()
  }, delay)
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
  // Every successful drain is an opportunity to re-read the rows we deferred behind
  // those writes (see `_deferred`). Cheap: a no-op unless something was actually parked.
  _unbindFlushListener?.()
  _unbindFlushListener = onOutboxFlushed(() => {
    void rereadDeferred()
  })
  // Wake recovery (thawed mobile tab / bfcache restore / network back): rejoin a dead
  // channel NOW instead of waiting out a heartbeat timeout, pull whatever the account
  // wrote while this device slept, and kick the outbox — its retry backoff timer was
  // frozen with the tab and may still be tens of seconds away.
  _unbindWake?.()
  _unbindWake = onWake(async () => {
    if (_channelUserId !== userId || _stopping) return
    // Refresh a stale token FIRST so the rejoin and the pull are both authorized
    // (GoTrueClient's own visibility handler races us; this await settles it).
    await liveUid()
    if (_channelUserId !== userId || _stopping) return
    ensureFeedAlive()
    void deltaPull()
    void flushOutbox()
  })
}

/** Resubscribe NOW if the channel is not (re)joining — the wake path's fast lane past
 *  the capped backoff. */
function ensureFeedAlive(): void {
  if (!_channelUserId || _stopping) return
  const state = (_channel as unknown as { state?: string } | null)?.state
  if (state === 'joined' || state === 'joining') return
  if (_resubscribeTimer) {
    clearTimeout(_resubscribeTimer)
    _resubscribeTimer = null
  }
  _resubscribeAttempt = 0
  const client = syncClient()
  const old = _channel
  _channel = null
  if (old && client) void client.removeChannel(old)
  subscribeChannel(_channelUserId)
}

function subscribeChannel(userId: string): void {
  const client = syncClient()
  if (!client) return
  _feedStatus.value = 'connecting'
  // Unique topic per subscribe: removeChannel is fire-and-forget, and re-subscribing
  // under an identical topic while the old channel tears down collides (the
  // ++channelSeq idiom used across the app).
  const topic = `user-docs:${userId}:${++_channelSeq}`
  const ch = client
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
  _channel = ch
  ch.subscribe((status) => {
    // Generation guard: realtime-js delivers a final CLOSED to a channel's own
    // callback when removeChannel unsubscribes it. Without this check, the CLOSED
    // from the channel scheduleResubscribe just removed would re-trigger
    // scheduleResubscribe — tearing the healthy replacement down every ~2s forever.
    if (_stopping || _channel !== ch) return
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
    // Detach BEFORE removeChannel: the removed channel's callback receives a final
    // CLOSED, and the generation guard only ignores it once _channel moved on.
    const old = _channel
    _channel = null
    if (old && client) void client.removeChannel(old)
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
  if (_pullRetryTimer) {
    clearTimeout(_pullRetryTimer)
    _pullRetryTimer = null
  }
  _pullRetryAttempt = 0
  _pullAgain = false
  const client = syncClient()
  if (_channel && client) void client.removeChannel(_channel)
  _channel = null
  _channelUserId = null
  _resubscribeAttempt = 0
  _feedStatus.value = 'off'
  _unbindFlushListener?.()
  _unbindFlushListener = null
  _unbindWake?.()
  _unbindWake = null
  // Deferrals belong to the account whose feed just stopped.
  _deferred.clear()
}

// ---------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------

function bindExitFlush(): void {
  if (_exitFlushBound || typeof window === 'undefined') return
  _exitFlushBound = true
  // Best-effort: flush the debounce window when the tab hides/closes. An upsert issued
  // from a closing tab can still be cut off — that is unavoidable here, because the
  // Supabase client's request is a plain fetch that a discarding document may drop. The
  // durability guarantee therefore does NOT rest on this: authored writes are journalled
  // to localStorage synchronously at enqueue time (see outbox JOURNAL_KEY) and replayed
  // by the next boot's hydrate. This hook just makes the common case land sooner.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushOutbox()
  })
  window.addEventListener('pagehide', () => {
    void flushOutbox()
  })
  // The journal (localStorage, spilling to IndexedDB) is what protects an unflushed write when
  // the tab dies. Only when NEITHER could be written is the browser's own "leave site?" prompt
  // the last line of defence, so ask then, and never otherwise (a prompt on every edit window
  // would be noise).
  window.addEventListener('beforeunload', (event) => {
    if (outboxJournalHealth().value === 'unsafe' && pendingWrites() > 0) {
      event.preventDefault()
      event.returnValue = ''
    }
  })
}

/** Full teardown for logout / privacy-mode activation: stop the feed, drop queued
 *  writes and the cache. Callers flush BEFORE this when the writes must survive. */
export function teardownCloudReplication(): void {
  stopDocFeed()
  stopLayoutSync()
  clearOutbox()
  unbindBootSnapshot()
  cacheClear()
  setLazyResidency(false)
  _hydrated.value = false
  // The next account hydrates its own deferred half (and an in-flight pull for the
  // outgoing one bails on its uid check). Open the gate on the way out: the cache is
  // empty now, so nobody is waiting for it to fill — and the incoming account's
  // hydration arms it again.
  _deferredHydrated = false
  releaseDeferredHydration()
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
  __resetBootSnapshot()
  stopDocFeed()
  _stopping = false
  _hydrated.value = false
  _deferredHydrated = false
  releaseDeferredHydration()
  _deferredPull = null
  _deferredPullUid = null
  _workspacesAdopter = null
  _collectionAppliers.clear()
  _settingsApplier = null
  _exitFlushBound = false
}
