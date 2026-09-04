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
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { DocCollection, DocRow } from '~/sync/docTypes'
import { TREE_DOC_ID, isSettingsDocKey, rowFromRecord, widgetChildId, widgetIdOfChild } from '~/sync/docTypes'
import {
  cacheApplyRow,
  cacheEntries,
  cacheGet,
  cacheHas,
  cacheReplaceAll,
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
  outboxStatus,
  replayJournal
} from '~/sync/outbox'
import { syncClient, liveUid } from '~/sync/session'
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
  scope?: { only?: readonly DocCollection[]; except?: readonly DocCollection[] }
): Promise<DocRow[] | null> {
  const byKey = new Map<string, DocRow>()
  let cursor = sinceExclusive
  let inclusive = false
  for (;;) {
    let query = client
      .from('user_docs')
      .select('collection, doc_id, data, deleted, origin, updated_at')
      .eq('user_id', uid)
      .order('updated_at', { ascending: true })
      .order('collection', { ascending: true })
      .order('doc_id', { ascending: true })
      .limit(PAGE_SIZE)
    if (scope?.only) query = query.in('collection', scope.only as string[])
    if (scope?.except) query = query.not('collection', 'in', `(${scope.except.join(',')})`)
    if (cursor) query = inclusive ? query.gte('updated_at', cursor) : query.gt('updated_at', cursor)
    const { data, error } = await query
    if (error || !data) return null
    for (const r of data) {
      const row = rowFromRecord(r)
      byKey.set(`${row.collection}\0${row.docId}`, row)
    }
    if (data.length < PAGE_SIZE) return [...byKey.values()]
    const last = (data[data.length - 1] as { updated_at: string }).updated_at
    if (inclusive && last === cursor) return null // a ≥PAGE_SIZE tie group — cannot advance
    cursor = last
    inclusive = true
  }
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
 * 'widget-version' and 'widget-chat' are here too, and they are the biggest of the
 * lot: versions are append-only, and pruneVersions' 50-cap almost never fires because
 * every commit extends the active parent chain, so a long-lived account carries every
 * build of every widget it has ever had — megabytes of source the first frame has no
 * use for. The first frame needs exactly ONE version per widget (the active one), and
 * hydrateActiveVersions below fetches precisely those by id.
 *
 * Deferring them has one hazard, and it is handled rather than avoided: a widget's ids
 * are derived from its child docs (docStore's allWidgetIds), so deleting a widget while
 * its children were missing from the cache would tombstone the head and leave orphan
 * rows that the next assemble RESURRECTS it from. Every cloudDb entry point that needs
 * the whole picture — delete, the full record read, recycle snapshot, export, the
 * version mutators — therefore awaits `whenDeferredHydrated()` first. They are all
 * already async, and all of them are user-initiated actions that cannot happen in the
 * fraction of a boot this window lasts.
 *
 * NOT deferrable: 'state'/'widget-data' are read as the runtime mounts, so deferring
 * them boots widgets with empty state.
 */
export const DEFERRED_HYDRATION_COLLECTIONS: readonly DocCollection[] = [
  'thumbnail',
  'usage',
  'notice',
  'copilot',
  'widget-version',
  'widget-chat'
]

/** Doc ids per `.in()` query — keeps the PostgREST URL well inside any gateway's
 *  limit while still fetching a big account's active versions in a few round trips. */
const BY_ID_CHUNK = 100
/** Chunks in flight at once. */
const BY_ID_PARALLEL = 4

/**
 * Pull ONE collection's docs by explicit id — the targeted half of the split boot.
 *
 * Returns whatever came back; a failed chunk is dropped rather than thrown, because
 * a missing active version degrades to "this widget renders when the deferred pull
 * lands a moment later", which is strictly better than failing the whole boot.
 */
async function fetchDocsByIds(
  client: SupabaseClient,
  uid: string,
  collection: DocCollection,
  docIds: string[]
): Promise<DocRow[]> {
  const chunks: string[][] = []
  for (let i = 0; i < docIds.length; i += BY_ID_CHUNK) chunks.push(docIds.slice(i, i + BY_ID_CHUNK))
  const out: DocRow[] = []
  for (let i = 0; i < chunks.length; i += BY_ID_PARALLEL) {
    const batch = await Promise.all(
      chunks.slice(i, i + BY_ID_PARALLEL).map(async (ids) => {
        const { data, error } = await client
          .from('user_docs')
          .select('collection, doc_id, data, deleted, origin, updated_at')
          .eq('user_id', uid)
          .eq('collection', collection)
          .in('doc_id', ids)
        if (error || !data) return [] as DocRow[]
        return data.map(rowFromRecord)
      })
    )
    for (const rows of batch) out.push(...rows)
  }
  return out
}

/**
 * The one child doc per widget the first frame actually reads: its ACTIVE version,
 * which is the code the runtime is about to execute.
 *
 * Called with the heads already in the cache (they come down in the bulk pull), so the
 * ids are known without another round trip. Legacy heads that still carry their
 * versions inline are skipped — their code is already here.
 */
async function hydrateActiveVersions(client: SupabaseClient, uid: string): Promise<number> {
  const wanted: string[] = []
  for (const [widgetId, head] of cacheEntries<{ activeVersionId?: string | null; versions?: unknown[] }>('widget')) {
    if (!head?.activeVersionId || head.versions?.length) continue
    wanted.push(widgetChildId(widgetId, head.activeVersionId))
  }
  if (!wanted.length) return 0
  const rows = await fetchDocsByIds(client, uid, 'widget-version', wanted)
  for (const row of rows) cacheApplyRow(row)
  return rows.length
}

/** How many docs a hydration pulled, for the boot trace. */
export interface HydrationStats {
  rows: number
  /** Of those, the widget versions fetched by id (one per widget) rather than in the
   *  paged pull — the measurement that says whether the split is paying off. */
  activeVersions: number
}

let _lastActiveVersionRows = 0

/**
 * Boot hydration: pull the docs the app needs to mount, clean-replace the cache,
 * rewrite the localStorage mirrors. Called on boot and on account switch, BEFORE the
 * workspace mounts / rehydrates. Throws on failure — the caller decides whether to
 * gate the app or retry; a half-hydrated cache is never left behind.
 *
 * The DEFERRED_HYDRATION_COLLECTIONS are not in it; the caller kicks off
 * hydrateDeferredCollections() once the app is up.
 */
export async function hydrateFromCloud(): Promise<HydrationStats> {
  const client = syncClient()
  if (!client) throw new Error('supabase client unavailable')
  const uid = await liveUid()
  if (!uid) throw new Error('no live session')

  _hydrated.value = false
  _deferredHydrated = false
  const rows = await fetchRowsSince(client, uid, '', { except: DEFERRED_HYDRATION_COLLECTIONS })
  if (!rows) throw new Error('cloud hydration failed')
  // Tombstones matter for the watermark but not the working set — cacheApplyRow
  // handles both.
  cacheReplaceAll(rows)
  // Then the single child doc per widget the canvas is about to run. Deliberately
  // AFTER cacheReplaceAll (which clears the cache) and before 'ready': a widget whose
  // active version has not landed renders an empty box.
  const activeVersions = await hydrateActiveVersions(client, uid)
  _lastActiveVersionRows = activeVersions
  writeWorkspacesMirror()
  writeSettingsMirror()
  _hydrated.value = true

  // Recover writes a previous tab queued but never flushed (it was closed or killed
  // inside its debounce window). Done AFTER cacheReplaceAll, so the replayed writes are
  // re-applied on top of the freshly hydrated cloud state rather than being wiped by it,
  // and the docs they touch are shadowed until they land.
  const replayed = replayJournal(uid)
  if (replayed) console.info(`[nexow] recovered ${replayed} unflushed write(s) from the previous session`)
  // Shut the gate: from here until the deferred pull lands, "not in the cache" does not
  // mean "does not exist" (see ~/sync/hydrationGate). Armed only on the SUCCESS path —
  // a hydration that threw leaves the gate open, so a boot that failed can never leave
  // a caller waiting on a pull that is not going to be started.
  armDeferredHydration()
  return { rows: rows.length + activeVersions, activeVersions: _lastActiveVersionRows }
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
  for (const row of rows) {
    if (hasPendingWrite(row.collection, row.docId)) {
      // The local write wins for now — but REMEMBER this doc. The watermark still has to
      // advance (it is a single high-water mark; later rows in this very batch would push
      // it past this row anyway), so "skip" used to mean "never seen again": once the row
      // aged past the 30s skew window it was never re-fetched, and if the local write then
      // failed to flush — an offline device retries with capped backoff indefinitely — the
      // doc was permanently divergent on this device, with the remote content discarded
      // and the stale local content never landing. Parking it means we re-read the
      // authoritative row as soon as our own write clears.
      _deferred.add(`${row.collection}\0${row.docId}`)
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
    if (row.collection === 'workspaces' || row.collection === 'screen') {
      layoutTouched = true
    } else {
      const list = touched.get(row.collection)
      if (list) list.push(row.docId)
      else touched.set(row.collection, [row.docId])
    }
  }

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
  const rows = await fetchRowsSince(client, uid, mark ? skewedSince(mark) : '')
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
  return true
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
}

/** Full teardown for logout / privacy-mode activation: stop the feed, drop queued
 *  writes and the cache. Callers flush BEFORE this when the writes must survive. */
export function teardownCloudReplication(): void {
  stopDocFeed()
  stopLayoutSync()
  clearOutbox()
  cacheClear()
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
