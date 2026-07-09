// Cloud-sync orchestration (last-write-wins snapshots).
//
// Singleton that drives app/sync/index.ts around the auth lifecycle:
//   - onSignIn  → reconcile local vs. cloud (establish, adopt, pull, push, or ask)
//   - auto-push → on a debounce/interval + when the tab is hidden, if a fresh
//                 checksum shows local state changed since the last sync
//   - focus-pull→ when the tab becomes visible, pull if the cloud moved ahead
//   - conflict  → a CAS miss or a divergent first-link surfaces a reconcile choice
//
// Dirtiness is derived by hashing exportBundle() (the one module that already
// knows the whole state graph) rather than instrumenting every write path — most
// writes bypass the storage funnels, so a hash compare is the reliable signal.
//
// Device-local bookkeeping (revision / last-synced checksum / device id / prefs)
// is persisted under `nexow-sync-*`, which app/backup/index.ts deliberately keeps
// out of the synced bundle.

import { ref, computed, watch, type Ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notify } from '~/utils/notify'
import {
  buildSnapshot,
  bundleChecksum,
  bundleHasContent,
  bundleHasSyncableState,
  pullMeta,
  pushSnapshot,
  pullSnapshot,
  fetchCloudBundle,
  isMissingStorageObject,
  type SyncMeta
} from '~/sync'
import { decideReconcile } from '~/sync/reconcile'
import { isAccountSwitchInProgress } from '~/composables/account/useAccounts'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { sealForCloud, openFromCloud } from '~/sync/credentials'
import { exportBundle, importBundle, type BackupBundle } from '~/backup'
import {
  fingerprint,
  baselineForAccount,
  saveBaseline,
  diffAgainstBaseline,
  hasMeaningfulChanges,
  type DomainDelta
} from '~/sync/baseline'
import {
  classifyDomains,
  buildMergedBundle,
  defaultChoices,
  classifyItems,
  defaultItemChoices,
  hasGenuineConflict,
  type DomainState,
  type DomainChoice,
  type WidgetItemChoices,
  type WidgetItemCollection
} from '~/sync/merge'
import { widgetHashes, libraryHashes, groupHashes, DOMAIN_ORDER, domainHashes, type SyncDomain } from '~/sync/domains'
import { onLocalStoreChange } from '~/utils/persistence/crossTab'
import { REALTIME_SYNC_KEY, realtimeSyncEnabled, setRealtimeSyncEnabled } from '~/sync/realtimePref'

/** Which id-keyed widget collections support per-item conflict resolution. */
const WIDGET_ITEM_COLLECTIONS: WidgetItemCollection[] = ['widgets', 'library', 'groups']
import {
  saveRecoverySnapshot,
  getRecoverySnapshot,
  openRecoveryBundle,
  clearRecoverySnapshot,
  type RecoverySnapshot
} from '~/backup/recovery'

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'reconcile'

/** Result of an explicit pushNow() — drives the header Save affordance feedback. */
export type PushOutcome = 'saved' | 'merge' | 'noop' | 'failed'

/** High-level state the header Save button renders (git-like). */
export type SyncState = 'signed-out' | 'clean' | 'unsaved' | 'updates' | 'diverged' | 'syncing' | 'error'

/** Everything the merge sheet needs to let the user resolve a divergence per domain.
 *  Built lazily by `openMerge` (downloads the cloud bundle + classifies the domains). */
export interface MergeContext {
  meta: SyncMeta
  /** This device's current snapshot (plaintext). */
  local: BackupBundle
  /** The cloud snapshot, unsealed (credentials restored). */
  cloud: BackupBundle
  /** Per-domain 3-way classification vs the last-synced baseline. */
  states: Record<SyncDomain, DomainState>
  /** The side chosen for each domain (auto for non-conflicts; user-flippable conflicts). */
  choices: Record<SyncDomain, DomainChoice>
  /** Phase 2 — when the WIDGETS domain conflicts, its per-item classification (widgets /
   *  library / groups, keyed by id) so the sheet can resolve individual widgets instead
   *  of the whole bucket. Absent when widgets isn't a conflict. */
  itemStates?: Record<WidgetItemCollection, Record<string, DomainState>>
  /** The chosen side per item (auto for non-conflicts; user-flippable conflicts). Passed
   *  to buildMergedBundle so the widgets domain merges per-item. */
  itemChoices?: WidgetItemChoices
}

const AUTO_KEY = 'nexow-sync-auto'
const SECRETS_KEY = 'nexow-sync-secrets'
const REV_KEY = 'nexow-sync-revision'
const CHECKSUM_KEY = 'nexow-sync-checksum'
const LAST_KEY = 'nexow-sync-last'
const DEVICE_KEY = 'nexow-sync-device'
// The account (user id) the current baseline — revision + last-synced checksum —
// belongs to. Persisted so the baseline SURVIVES sign-out: re-signing into the SAME
// account fast-forwards instead of prompting, while a DIFFERENT account is treated as
// an unlinked first link (the baseline is ignored). This is what stops the reconcile
// modal from popping up on every returning sign-in.
const ACCOUNT_KEY = 'nexow-sync-account'
const AUTO_PUSH_INTERVAL_MS = 20_000
// Realtime auto-push: how long after an edit settles before pushing to the cloud, so a
// drag/generate burst collapses into one push (the local persist already debounces 200ms).
const REALTIME_PUSH_DEBOUNCE_MS = 1_500
const RECONCILE_SNOOZE_KEY = 'nexow-sync-reconcile-snoozed'
// HARD anti-loop guard. A pull applies the cloud snapshot then reloads the page so the
// in-memory singletons re-read storage; the auth plugin re-runs reconcile on every boot,
// so a pull that keeps being re-selected for the SAME revision would reload forever (the
// X-logo splash → ~92% → reload loop). We stamp the revision we last reloaded FOR into
// sessionStorage (tab-scoped, cleared on tab close) and refuse to pull-reload that exact
// revision twice in one session — converging to a no-op instead. A genuinely newer cloud
// revision has a different stamp, so legitimate catch-up pulls are unaffected.
const PULL_RELOAD_KEY = 'nexow-sync-pull-reload'

// Runtime state (not persisted).
const _status = ref<SyncStatus>('idle')
const _error = ref<string | null>(null)
// A pending per-domain merge (both sides changed) awaiting the user's resolution.
// Replaces the old binary "use this device / use the cloud" reconcile modal.
const _merge = ref<MergeContext | null>(null)
// The cloud holds a newer revision than our baseline (another device pushed). Drives
// the "updates available" button state. Refreshed by the metadata-only status checks;
// deliberately NOT set by the cheap local interval so it needs no per-tick network.
const _behind = ref(false)
// Per-domain unsynced changes vs the last-synced baseline (the popover's "what changed"
// list). Recomputed locally (no network) on the status ticks.
const _changes = ref<DomainDelta[]>([])
// The pre-pull "undo" snapshot, if one exists (see app/backup/recovery.ts). Loaded on
// init and refreshed whenever a pull replaces local content.
const _recovery = ref<RecoverySnapshot | null>(null)

// Persisted mirrors.
const _localRevision = ref(0)
const _lastChecksum = ref<string | null>(null)
const _lastSyncedAt = ref<number | null>(null)
const _deviceId = ref('')
// The account the baseline above belongs to (see ACCOUNT_KEY). Null before the first
// successful sync on this device.
const _accountId = ref<string | null>(null)
// Local state has un-synced changes (checksum drifted from the last-synced baseline).
// Drives the "Save to cloud" affordance; refreshed by the same tick that auto-pushes.
const _dirty = ref(false)

// Captured singletons + prefs (set on first init inside a Nuxt context).
// useSupabaseUser() holds the JWT claims (not a User), so the id is `sub`.
let _client: SupabaseClient | null = null
let _user: Ref<{ sub?: string; id?: string } | null> | null = null
let _autoSync: Ref<boolean> | null = null
let _realtimeRef: Ref<boolean> | null = null
let _syncSecretsRef: Ref<boolean> | null = null
let _busy = false
let _initialized = false
let _listenersBound = false
// Trailing-debounce timer for the realtime cloud push (edit-driven, see scheduleRealtimePush).
let _realtimePushTimer: ReturnType<typeof setTimeout> | null = null
// Collapses the burst of `nexow-sync-*` storage events one sibling-tab push emits into a
// single status refresh.
let _crossTabStatusTimer: ReturnType<typeof setTimeout> | null = null
// Trailing-debounce for the local-only change list refresh (edit-driven, no network).
let _localStatusTimer: ReturnType<typeof setTimeout> | null = null

/** The signed-in user's id from the JWT claims (`sub`), or null. */
function uid(): string | null {
  const u = _user?.value
  return u?.sub ?? u?.id ?? null
}

// Refresh a token this close to (or past) expiry rather than firing a request that
// races it.
const TOKEN_REFRESH_SKEW_MS = 30_000

/**
 * The signed-in user's id, but ONLY when we hold a LIVE access token — refreshing a
 * lapsed/near-expiry one first. Every Storage/PostgREST call in this module must gate on
 * this, not the cheap `uid()`.
 *
 * Why: `useSupabaseUser()` (and thus `uid()`) stays populated from persisted claims even
 * after the access token has expired. A naive gate then builds a valid `<uid>/…` path yet
 * fires the request UNAUTHENTICATED, and Storage RLS rejects it exactly the way the user
 * saw — a 403 "new row violates row-level security policy" on upload, and "Object not
 * found" on download (RLS hides the object rather than revealing it exists). In practice
 * this hits the 20s auto-push / visibility handlers running in a long-backgrounded tab
 * whose refresh timer was throttled, so the doomed request also spams an error toast on
 * every tick.
 *
 * `getSession()` reads local storage and transparently refreshes an already-expired
 * token (its only network call); the refreshed token propagates to the storage/postgrest
 * sub-clients. We additionally force a refresh inside the skew window. Returns null — so
 * the caller SKIPS QUIETLY (no error toast) — when there is no recoverable session.
 */
async function liveUid(): Promise<string | null> {
  if (!_client) return null
  try {
    const { data, error } = await _client.auth.getSession()
    let session = data.session
    if (error || !session) return null
    const expMs = (session.expires_at ?? 0) * 1000
    if (expMs && expMs - Date.now() < TOKEN_REFRESH_SKEW_MS) {
      const refreshed = await _client.auth.refreshSession()
      if (refreshed.error || !refreshed.data.session) return null
      session = refreshed.data.session
    }
    return session.user?.id ?? null
  } catch {
    return null
  }
}
function secretsOn(): boolean {
  return _syncSecretsRef?.value ?? false
}
function autoOn(): boolean {
  return _autoSync?.value ?? false
}
/** Realtime sync (default ON): drives instant cross-tab propagation + cross-device
 *  auto-push on edit + auto-live-pull. Falls back to the plain mirror before init. */
function realtimeOn(): boolean {
  return _realtimeRef?.value ?? realtimeSyncEnabled()
}

/** Push to the cloud shortly after an edit settles, when Realtime sync is on. Trailing-
 *  debounced so an edit burst collapses into one push. Reuses maybeAutoPush, so every
 *  anti-wipe / CAS / token guard still applies. Fired from the same-tab change fan-out
 *  (onLocalStoreChange) + the layout persist nudge. */
function scheduleRealtimePush(): void {
  if (!import.meta.client || !realtimeOn()) return
  if (_realtimePushTimer) clearTimeout(_realtimePushTimer)
  _realtimePushTimer = setTimeout(() => {
    _realtimePushTimer = null
    void maybeAutoPush()
  }, REALTIME_PUSH_DEBOUNCE_MS)
}

/** Recompute the per-domain change list and dirty flag locally (no network). Cheap
 *  enough to run on every edit so the Save button tracks changes in real time. */
async function refreshLocalStatus() {
  const id = uid()
  if (!id) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    _changes.value = diffAgainstBaseline(bundle, baselineForAccount(id))
    _dirty.value = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
  } catch {
    /* advisory — leave the last-known state */
  }
}

/** Trailing-debounce local status refresh so an edit burst collapses into one diff. */
function scheduleLocalStatusRefresh(): void {
  if (!import.meta.client) return
  if (_localStatusTimer) clearTimeout(_localStatusTimer)
  _localStatusTimer = setTimeout(() => {
    _localStatusTimer = null
    void refreshLocalStatus()
  }, 300)
}

function setStatus(s: SyncStatus) {
  _status.value = s
  _busy = s === 'syncing'
  if (s !== 'error') _error.value = null
}

function setLocalState(rev: number, checksum: string | null) {
  _localRevision.value = rev
  _lastChecksum.value = checksum
  if (!import.meta.client) return
  localStorage.setItem(REV_KEY, String(rev))
  if (checksum) localStorage.setItem(CHECKSUM_KEY, checksum)
  else localStorage.removeItem(CHECKSUM_KEY)
}

/** Tag the current baseline with the account it belongs to (see ACCOUNT_KEY). Called
 *  at every point that records a fresh baseline (push, adopt, pull) so a later sign-in
 *  can tell "same account → fast-forward" from "different account → treat as first link". */
function setSyncAccount(id: string | null) {
  _accountId.value = id
  if (!import.meta.client) return
  if (id) localStorage.setItem(ACCOUNT_KEY, id)
  else localStorage.removeItem(ACCOUNT_KEY)
}

/** The account-scoped baseline for `decideReconcile`: the stored revision/checksum are
 *  only trustworthy when they belong to the account we're signed into now. For any other
 *  account they're ignored (revision 0 / no checksum) so a cross-account sign-in is
 *  treated as an unlinked first link, never a silent fast-forward. */
function baselineFor(id: string): { revision: number; checksum: string | null } {
  return _accountId.value === id
    ? { revision: _localRevision.value, checksum: _lastChecksum.value }
    : { revision: 0, checksum: null }
}

function touchSynced() {
  _lastSyncedAt.value = Date.now()
  _dirty.value = false
  if (import.meta.client) localStorage.setItem(LAST_KEY, String(_lastSyncedAt.value))
}

/** Persist the last-synced BASELINE fingerprint (the 3-way-merge ancestor + the diff
 *  source for the Save popover) and reset the derived "changed / behind" signals. Call
 *  at every point that records a fresh baseline — push, adopt, pull, merge — passing the
 *  UNSEALED bundle now agreed with the cloud. */
function recordBaseline(bundle: BackupBundle, accountId: string, revision: number) {
  const base = fingerprint(bundle, accountId, revision)
  saveBaseline(base)
  _changes.value = diffAgainstBaseline(bundle, base) // all-unchanged now
  _behind.value = false
}

function fail(e: unknown) {
  _error.value = e instanceof Error ? e.message : String(e ?? 'Sync failed')
  _status.value = 'error'
  _busy = false
  notify({ level: 'error', title: 'Sync failed', description: _error.value })
}

/** User dismissed the reconcile modal — suppress auto re-prompts for this tab session. */
function reconcileSnoozed(): boolean {
  if (!import.meta.client) return false
  return sessionStorage.getItem(RECONCILE_SNOOZE_KEY) === '1'
}

function snoozeReconcile() {
  if (import.meta.client) sessionStorage.setItem(RECONCILE_SNOOZE_KEY, '1')
}

function clearReconcileSnooze() {
  if (import.meta.client) sessionStorage.removeItem(RECONCILE_SNOOZE_KEY)
}

/** Stamp the revision we're about to pull + reload for, so the post-reload reconcile can
 *  detect (and refuse) a repeat pull-reload of the same revision — the hard loop stop. */
function markPullReload(revision: number) {
  if (import.meta.client) sessionStorage.setItem(PULL_RELOAD_KEY, String(revision))
}

/** Did this tab session already pull + reload for exactly this revision? Pulling it
 *  again would loop, so the caller converges to a no-op instead of reloading. */
function alreadyPulledReload(revision: number): boolean {
  if (!import.meta.client) return false
  return sessionStorage.getItem(PULL_RELOAD_KEY) === String(revision)
}

/**
 * Adopt a pulled revision WITHOUT reloading. Used to break a pull→reload loop: we've
 * already imported this revision's content in a prior boot this session, so all that's
 * left is to record it as our baseline and settle into a stable no-op. The next boot's
 * reconcile then sees a matching (or fast-forwardable) baseline instead of re-pulling.
 */
async function convergeToRevision(meta: SyncMeta) {
  console.warn('[nexow] sync: refusing a repeat pull-reload for revision', meta.revision, '— converging instead')
  setLocalState(meta.revision, meta.checksum ?? null)
  const id = uid()
  if (id) {
    setSyncAccount(id)
    try {
      recordBaseline(await exportBundle({ includeSecrets: secretsOn() }), id, meta.revision)
    } catch {
      /* baseline is best-effort */
    }
  }
  touchSynced()
  setStatus('idle')
  _busy = false
}

/** Pull the cloud snapshot, unless we already pulled + reloaded this exact revision this
 *  session — in which case converge (no reload) so we can never loop. */
async function pullOrConverge(meta: SyncMeta) {
  if (alreadyPulledReload(meta.revision)) {
    await convergeToRevision(meta)
    return
  }
  await applyPull(meta)
}

/**
 * Open the per-domain merge sheet for a genuine divergence (both sides changed).
 * Downloads + unseals the cloud snapshot, classifies each domain against the
 * last-synced baseline, and stages default choices (auto-resolve non-conflicts).
 * No-ops when the user snoozed the prompt this tab session. Respects the local
 * secrets policy: a secrets-off device never adopts the cloud's connections.
 */
async function openMerge(meta: SyncMeta | null, opts?: { forceSheet?: boolean }) {
  if (!meta || reconcileSnoozed()) {
    setStatus('idle')
    _busy = false
    return
  }
  const id = await liveUid()
  if (!_client || !id) {
    setStatus('idle')
    _busy = false
    return
  }
  setStatus('syncing')
  try {
    const cloud = await fetchCloudBundle(_client, meta, { unseal: openFromCloud })
    const { bundle: local } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    const states = classifyDomains(base, local, cloud)
    if (!secretsOn()) states.connections = 'unchanged'

    // classifyDomains marks lh===ch as 'unchanged' even when both sides moved since
    // the baseline — which leaves the review sheet empty while the popover still lists
    // edits. Re-derive those domains from per-side baseline diffs when force-reviewing.
    if (opts?.forceSheet) {
      const lh = domainHashes(local)
      const ch = domainHashes(cloud)
      const localDeltas = diffAgainstBaseline(local, base)
      const cloudDeltas = diffAgainstBaseline(cloud, base)
      for (const d of DOMAIN_ORDER) {
        if (states[d] !== 'unchanged') continue
        const localCh = localDeltas.find((x) => x.domain === d)?.changed
        const cloudCh = cloudDeltas.find((x) => x.domain === d)?.changed
        if (localCh && cloudCh) states[d] = lh[d] === ch[d] ? 'local-only' : 'conflict'
        else if (localCh) states[d] = 'local-only'
        else if (cloudCh) states[d] = 'cloud-only'
        else if (lh[d] !== ch[d]) states[d] = 'conflict'
      }
    }

    // Phase 2: when the widgets domain conflicts, expand it into a per-ITEM
    // classification (widgets / library / groups) so the sheet resolves individual
    // widgets. Only one side touched an item → auto; both touched → user picks.
    let itemStates: MergeContext['itemStates']
    let itemChoices: WidgetItemChoices | undefined
    if (states.widgets === 'conflict') {
      const localHashes = { widgets: widgetHashes(local), library: libraryHashes(local), groups: groupHashes(local) }
      const cloudHashes = { widgets: widgetHashes(cloud), library: libraryHashes(cloud), groups: groupHashes(cloud) }
      const baseHashes = { widgets: base?.widgets, library: base?.library, groups: base?.groups }
      itemStates = { widgets: {}, library: {}, groups: {} }
      itemChoices = { widgets: {}, library: {}, groups: {} }
      for (const col of WIDGET_ITEM_COLLECTIONS) {
        itemStates[col] = classifyItems(baseHashes[col], localHashes[col], cloudHashes[col])
        itemChoices[col] = defaultItemChoices(itemStates[col])
      }
    }

    // No domain (or per-item) BOTH sides changed → nothing to ask; converge
    // automatically instead of popping an empty/pointless sheet — unless the user
    // explicitly asked to review (forceSheet), in which case always show the sheet.
    if (!opts?.forceSheet && !hasGenuineConflict(states, itemStates)) {
      await autoConverge(meta, id, local, cloud, states, itemChoices)
      return
    }

    _merge.value = { meta, local, cloud, states, choices: defaultChoices(states), itemStates, itemChoices }
    setStatus('reconcile')
    _busy = false
  } catch (e) {
    // The metadata references a snapshot object that no longer exists (pruned by a race
    // or RLS-hidden). Mirror applyPull's missingObject branch: converge to idle quietly
    // rather than spamming a "Sync failed — Object not found" toast on every auto-push
    // tick. A later push re-creates the object and the next reconcile resolves it.
    if (isMissingStorageObject(e)) {
      if (opts?.forceSheet) {
        notify({ level: 'warn', title: 'Could not load cloud snapshot', description: 'Try saving again in a moment.' })
      }
      setStatus('idle')
      _busy = false
      return
    }
    fail(e)
  }
}

// ---- core operations -------------------------------------------------------

async function doPush(expected: number, bundle: Awaited<ReturnType<typeof buildSnapshot>>['bundle'], checksum: string) {
  // Authoritative auth gate right before the Storage upload + CAS RPC: a stale token
  // here is what produced the RLS-403 on `<uid>/<rev>.json`. liveUid refreshes it or
  // returns null, in which case we skip silently rather than fire a doomed request.
  const id = await liveUid()
  if (!_client || !id) return
  setStatus('syncing')
  try {
    // Seal plaintext credentials into the encrypted server vault, replacing them with
    // an opaque ref, BEFORE the snapshot leaves the browser. Throws (→ sync error) if
    // credential sync was requested but the vault is unreachable — we never fall back
    // to uploading plaintext. The checksum stays that of the UNSEALED bundle.
    const upload = await sealForCloud(bundle)
    const res = await pushSnapshot({
      client: _client,
      userId: id,
      expectedRevision: expected,
      includeSecrets: secretsOn(),
      deviceId: _deviceId.value,
      bundle: upload,
      checksum
    })
    if (res.ok) {
      setLocalState(res.revision, res.checksum)
      setSyncAccount(id)
      // Record the baseline from the UNSEALED bundle we just pushed (not `upload`,
      // whose credentials are vaulted) so later diffs/merges compare like-for-like.
      recordBaseline(bundle, id, res.revision)
      touchSynced()
      setStatus('idle')
      // Best-effort GC of superseded ciphertext rows now that this snapshot is live.
      void pruneVaultExcept(upload.credentialRef)
    } else if (res.conflict) {
      // Another device pushed since our revision → both sides changed → open the merge.
      await openMerge(await pullMeta(_client, id))
    } else {
      fail(res.error)
    }
  } catch (e) {
    fail(e)
  }
}

/** Best-effort GC of superseded credential-vault rows after a successful push. Keeps
 *  only the row the just-uploaded snapshot references (older rows belong to snapshots
 *  that are themselves being pruned), holding the vault at ~one row per user. Uses the
 *  owner's RLS-scoped select+delete — no service role needed. Never throws. */
async function pruneVaultExcept(keepRef: string | undefined): Promise<void> {
  const id = uid()
  if (!_client || !id || !keepRef) return
  try {
    const { data } = await _client.from('sync_credentials').select('id').eq('user_id', id)
    const stale = ((data ?? []) as { id: string }[]).map((r) => r.id).filter((rid) => rid !== keepRef)
    if (stale.length) await _client.from('sync_credentials').delete().in('id', stale)
  } catch (e) {
    console.warn('[nexow] could not prune superseded sync credentials', e)
  }
}

async function applyPull(meta: SyncMeta, opts?: { force?: boolean }) {
  // Refresh the token before the Storage download, else RLS reports the (existing)
  // object as "Object not found". Skip quietly when there is no recoverable session.
  const id = await liveUid()
  if (!_client || !id) return
  setStatus('syncing')
  try {
    // Capture this device's FULL state (incl. secrets — it never leaves the browser)
    // BEFORE the destructive import, so adopting the cloud is REVERSIBLE: if the cloud
    // copy was empty/wrong, the user restores this snapshot in one click. This is what
    // makes "Use the cloud" safe to force past the empty-remote guard.
    const localBundle = await exportBundle({ includeSecrets: true })
    const localHasContent = bundleHasContent(localBundle)
    if (localHasContent) {
      // saveRecoverySnapshot seals credentials under the device key; keep the SEALED
      // record in memory (never the plaintext bundle we just exported).
      const saved = await saveRecoverySnapshot(localBundle)
      if (saved) _recovery.value = saved
    }
    // Guard the destructive import: refuse to REPLACE populated local with an EMPTY
    // remote (the poisoned-cloud scenario). Only guard when local has data — pulling
    // empty over empty is harmless — and never when the user explicitly chose "use
    // cloud" (force), which is now safe because the recovery snapshot above is saved.
    const refuseEmpty = !opts?.force && localHasContent
    const res = await pullSnapshot(_client, meta, { refuseEmpty, unseal: openFromCloud })
    if (!res.ok) {
      if (res.refusedEmpty) {
        // Cloud is empty but we hold real data → don't wipe. Open the merge: every
        // populated domain classifies as local-only, so confirming pushes this device
        // up; the user can still choose the empty cloud per domain if they mean to.
        await openMerge(meta)
        return
      }
      if (res.missingObject) {
        // Metadata references a blob that no longer exists (deleted object or RLS
        // hiding it). Not a user-facing failure — skip quietly so the 20s auto-push
        // loop doesn't spam error toasts or re-open the reconcile modal.
        setStatus('idle')
        _busy = false
        return
      }
      fail(res.error)
      return
    }
    // Adopt the pulled revision BEFORE reload so we boot already in sync.
    setLocalState(meta.revision, meta.checksum ?? null)
    setSyncAccount(id)
    // Fingerprint the freshly-imported cloud content as the new baseline (exportBundle
    // reads storage, which pullSnapshot just replaced). Best-effort: a post-reload adopt
    // backfills it if this throws.
    try {
      recordBaseline(await exportBundle({ includeSecrets: secretsOn() }), id, meta.revision)
    } catch {
      /* baseline is best-effort */
    }
    touchSynced()
    // Stamp this revision so the reconcile that runs right after the reload refuses to
    // pull-reload it a second time — the hard stop against an infinite reload loop.
    markPullReload(meta.revision)
    if (import.meta.client) window.location.reload()
  } catch (e) {
    fail(e)
  }
}

/** Full reconcile: establish / adopt / pull / push / or ask. Used on sign-in and
 *  by the manual "Sync now". The branch policy lives in the pure `decideReconcile`
 *  (app/sync/reconcile.ts, unit-tested there); this only performs the I/O. */
async function reconcile() {
  if (isAccountSwitchInProgress()) return
  // Refresh first so `pullMeta` reads the real server row (a stale token would make it
  // look like a never-synced account and mis-branch the reconcile into 'establish').
  const id = await liveUid()
  if (!_client || !id || _busy) return
  clearReconcileSnooze()
  setStatus('syncing')
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const meta = await pullMeta(_client, id)
    const baseline = baselineFor(id)
    const action = decideReconcile({
      localHasContent: bundleHasContent(bundle),
      localHasSyncableState: bundleHasSyncableState(bundle),
      localChecksum: checksum,
      baselineChecksum: baseline.checksum,
      localRevision: baseline.revision,
      meta
    })
    // 'adopt' | 'pull' | 'prompt' are only returned when meta is non-null.
    switch (action) {
      case 'establish':
        await doPush(0, bundle, checksum) // seed the cloud from this device
        break
      case 'adopt':
        setLocalState(meta!.revision, checksum) // identical content — just record the revision
        setSyncAccount(id)
        recordBaseline(bundle, id, meta!.revision)
        touchSynced()
        setStatus('idle')
        break
      case 'pull':
        await pullOrConverge(meta!) // server newer → pull + reload (loop-guarded, empty-remote-guarded)
        break
      case 'prompt':
        await openMerge(meta) // true divergence (both sides changed) → per-domain merge sheet
        break
      case 'push':
        await doPush(baseline.revision, bundle, checksum) // local newer → push
        break
      case 'idle':
      default:
        setStatus('idle')
        break
    }
  } catch (e) {
    fail(e)
  }
}

/** Refresh the dirty flag and, when auto-sync is on, push local changes up.
 *  Always recomputes `_dirty` (even with auto-sync OFF) so the manual "Save to cloud"
 *  affordance knows there's something to save. */
async function maybeAutoPush() {
  if (isAccountSwitchInProgress()) return
  const id = await liveUid()
  if (!_client || !id || _busy || _merge.value || reconcileSnoozed()) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    // A push is only meaningful when the snapshot changed AND holds something worth
    // sending. Never AUTO-push a snapshot with NOTHING in it — not even settings. A
    // fully empty local is almost always transient (fresh reload, cleared storage, a
    // second profile) and pushing it would bump the cloud revision. We DO allow a
    // settings-only push (theme/language/layout with no widget yet) so those sync; the
    // anti-wipe guarantee still holds because pushSnapshot reports the STRICT
    // bundleHasContent as p_has_content, so the server refuses this push if it would
    // overwrite a populated snapshot (a cleared-out device can't wipe the cloud — it
    // gets a conflict and pulls its data back instead). A genuine "delete everything"
    // reaches the cloud only via an explicit action, never the 20s autosave.
    // Refresh the popover's per-domain change list locally (no network) on every tick,
    // so the Save button reflects meaningful edits even when auto-sync is off.
    _changes.value = diffAgainstBaseline(bundle, baselineForAccount(id))
    const pending = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    _dirty.value = pending
    if (!pending) return
    // Auto-push when EITHER background auto-sync or realtime sync is on; otherwise stay
    // dirty for the user's manual "Save to cloud".
    if (!autoOn() && !realtimeOn()) return
    // Only auto-push against a baseline that belongs to THIS account; otherwise let the
    // full reconcile establish/adopt first (avoids CASing with a stale foreign revision).
    if (_accountId.value !== id) return
    await doPush(_localRevision.value, bundle, checksum)
  } catch (e) {
    fail(e)
  }
}

/** Recompute changes / behind / dirty from live storage vs the persisted baseline. */
async function settleSyncStatus() {
  const id = uid()
  if (!id) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    _changes.value = diffAgainstBaseline(bundle, base)
    _dirty.value = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    if (_client) {
      const live = await liveUid()
      if (live) {
        const meta = await pullMeta(_client, live)
        _behind.value = !!meta && meta.revision > baselineFor(live).revision
      }
    }
  } catch {
    /* advisory */
  }
}

/** Explicit "Save to cloud now": push local changes regardless of the auto-sync
 *  setting. A concurrent cloud edit turns this into a CAS miss → the reconcile prompt,
 *  which is correct (both sides changed = a genuine conflict). */
async function pushNow(): Promise<PushOutcome> {
  const id = await liveUid()
  if (!_client || !id || _busy) return 'failed'
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    const pending = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    const staleBaseline = hasMeaningfulChanges(bundle, base)

    // Truly clean — nothing to upload and baseline fingerprint matches.
    if (!pending && !staleBaseline) {
      _dirty.value = false
      _behind.value = false
      _changes.value = diffAgainstBaseline(bundle, base)
      setStatus('idle')
      return 'noop'
    }

    // Bookkeeping checksum already matches but the baseline fingerprint drifted — realign.
    if (!pending && staleBaseline) {
      recordBaseline(bundle, id, _localRevision.value)
      touchSynced()
      setStatus('idle')
      return 'saved'
    }

    await doPush(baselineFor(id).revision, bundle, checksum)

    if (_status.value === 'error') return 'failed'
    if (_merge.value) return 'merge'

    // Re-read live storage; if domain hashes still drift, force baseline to current export.
    await settleSyncStatus()
    if (_changes.value.some((c) => c.changed) || _behind.value) {
      const { bundle: fresh } = await buildSnapshot(secretsOn())
      recordBaseline(fresh, id, _localRevision.value)
      _behind.value = false
    }
    if (_changes.value.some((c) => c.changed) || _behind.value) {
      setStatus('idle')
      return 'failed'
    }
    touchSynced()
    setStatus('idle')
    return 'saved'
  } catch (e) {
    fail(e)
    return 'failed'
  }
}

/**
 * Metadata-only status refresh for the Save button — recompute the local per-domain
 * change list and whether the cloud moved ahead of our baseline. No writes, so it's
 * safe in manual mode. Called on tab-focus, when the Save popover opens, and after a
 * push. Skips quietly (no toast) when there's no live session.
 */
async function refreshStatus() {
  const id = await liveUid()
  if (!_client || !id || _busy || _merge.value) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const baseline = baselineFor(id)
    _changes.value = diffAgainstBaseline(bundle, baselineForAccount(id))
    _dirty.value = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    const meta = await pullMeta(_client, id)
    _behind.value = !!meta && meta.revision > baseline.revision
  } catch {
    /* status is advisory — a failed refresh just leaves the last-known state */
  }
}

/** On tab-focus: always refresh the button state; in AUTO mode also act on the cloud
 *  (pull/push/adopt/merge) like before. Manual mode reflects state but never writes. */
async function onFocusPull() {
  // Returning to a backgrounded tab is the classic expired-token moment; refresh so the
  // metadata read (and any resulting pull) is authenticated instead of silently no-op'ing.
  const id = await liveUid()
  if (!_client || !id || _busy || _merge.value || reconcileSnoozed()) return
  await refreshStatus()
  if (!autoOn()) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const meta = await pullMeta(_client, id)
    const baseline = baselineFor(id)
    const action = decideReconcile({
      localHasContent: bundleHasContent(bundle),
      localHasSyncableState: bundleHasSyncableState(bundle),
      localChecksum: checksum,
      baselineChecksum: baseline.checksum,
      localRevision: baseline.revision,
      meta
    })
    switch (action) {
      case 'pull':
        await pullOrConverge(meta!)
        break
      case 'push':
        await doPush(baseline.revision, bundle, checksum)
        break
      case 'establish':
        await doPush(0, bundle, checksum)
        break
      case 'adopt':
        setLocalState(meta!.revision, checksum)
        setSyncAccount(id)
        recordBaseline(bundle, id, meta!.revision)
        touchSynced()
        setStatus('idle')
        break
      case 'prompt':
        await openMerge(meta)
        break
      default:
        setStatus('idle')
    }
  } catch (e) {
    fail(e)
  }
}

/**
 * Explicit "Pull updates from cloud" (the button's cloud-ahead action). A clean
 * fast-forward pulls + reloads; if local ALSO changed, it opens the merge instead so we
 * never silently drop this device's edits.
 */
async function pullNow() {
  const id = await liveUid()
  if (!_client || !id || _busy) return
  try {
    const meta = await pullMeta(_client, id)
    if (!meta) {
      _behind.value = false
      setStatus('idle')
      return
    }
    const { bundle } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    const baseline = baselineFor(id)
    if (meta.revision <= baseline.revision) {
      _behind.value = false
      setStatus('idle')
      return
    }
    // Cloud moved ahead. If we also have unsynced edits, that's a divergence → merge.
    if (diffAgainstBaseline(bundle, base).some((d) => d.changed)) {
      await openMerge(meta)
      return
    }
    await pullOrConverge(meta)
  } catch (e) {
    fail(e)
  }
}

/**
 * Header "Review changes" action. The button shows in the DIVERGED state — this device has
 * unsynced edits AND the cloud moved ahead (both sides changed), which realtime sync
 * deliberately leaves for manual resolution instead of surprising the user with a modal.
 *
 * openMerge needs the REAL cloud metadata: the button previously called openMerge(null),
 * which bails immediately, so it looked dead. We fetch the current meta here. We also clear
 * any reconcile snooze first — the user is explicitly asking to review, so a sheet they
 * dismissed earlier this session must not suppress the one they just requested. openMerge
 * Opens the per-domain merge sheet for a divergence (both sides changed). forceSheet
 * ensures every changed domain is listed even when there is no genuine per-item conflict.
 */
async function reviewChanges() {
  const id = await liveUid()
  if (!_client || !id) return
  clearReconcileSnooze()
  // User-initiated review must not be silently dropped behind a background sync tick.
  if (_status.value === 'syncing') setStatus('idle')
  _busy = false
  const meta = await pullMeta(_client, id)
  if (!meta) {
    notify({ level: 'warn', title: 'Nothing to review', description: 'No cloud snapshot exists yet.' })
    return
  }
  await openMerge(meta, { forceSheet: true })
}

/**
 * Discard unsynced local edits and restore the last cloud snapshot. Saves a recovery
 * snapshot first (like applyPull) so the revert is undoable from the account panel.
 */
async function revertLocalChanges() {
  const id = await liveUid()
  if (!_client || !id || _busy) return
  clearReconcileSnooze()
  try {
    const meta = await pullMeta(_client, id)
    if (!meta) {
      setStatus('idle')
      return
    }
    await applyPull(meta, { force: true })
  } catch (e) {
    fail(e)
  }
}

/**
 * A peer device pushed a new revision (Realtime UPDATE on user_sync — see
 * plugins/sync-realtime.client.ts). Refresh the badge, then — if this device has
 * nothing unsynced to lose — fast-forward pull so it goes live ("Live after Save").
 *
 * A DIRTY device is intentionally left showing "updates available"/diverged and is
 * neither auto-pulled (would clobber local edits) nor shown a surprise merge modal;
 * the user resolves it on their own time via the Save button. This is deliberately
 * independent of the auto-push toggle — that governs OUTGOING edits, whereas
 * receiving a peer's saved state live is the whole point of the cross-device feature.
 * The pusher receives its own UPDATE too, but by then baseline==cloud so it's a no-op.
 */
async function onRemoteRevision() {
  const id = await liveUid()
  if (!_client || !id || _busy || _merge.value) return
  await refreshStatus()
  // refreshStatus set _behind (cloud ahead of our baseline) and _dirty (unsynced
  // local edits). Live-pull only a clean, behind device — and only when Realtime sync
  // is on; with it off a peer push just badges "updates available" for a manual pull.
  if (realtimeOn() && _behind.value && !_dirty.value) await pullNow()
}

function bindListeners() {
  if (_listenersBound || !import.meta.client) return
  _listenersBound = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void maybeAutoPush()
    else void onFocusPull()
  })
  // Best-effort flush on unload (can't await; catches most same-session edits).
  window.addEventListener('beforeunload', () => void maybeAutoPush())
  window.setInterval(() => void maybeAutoPush(), AUTO_PUSH_INTERVAL_MS)
}

/** Is a user signed in? (JWT claims carry the id as `sub`.) */
const _signedIn = computed(() => {
  const u = _user?.value
  return !!(u?.sub ?? u?.id)
})

/** The git-like state the header Save button renders. */
const _syncState = computed<SyncState>(() => {
  if (!_signedIn.value) return 'signed-out'
  if (_status.value === 'error') return 'error'
  if (_status.value === 'syncing') return 'syncing'
  if (_merge.value) return 'diverged'
  const changed = _changes.value.some((c) => c.changed)
  if (changed && _behind.value) return 'diverged'
  if (changed) return 'unsaved'
  if (_behind.value) return 'updates'
  return 'clean'
})

/** Count of meaningful unsynced changes (for the button's "N unsaved" tooltip). */
const _changeCount = computed(() => _changes.value.filter((c) => c.changed).length)

export function useSync() {
  // Manual-first: auto-sync defaults OFF (opt-in for power users in Settings). The Save
  // button drives pushes; auto-pull on sign-in still happens via reconcile().
  const autoSync = usePersistedBooleanState(AUTO_KEY, false)
  const syncSecrets = usePersistedBooleanState(SECRETS_KEY, false)
  // Realtime sync defaults ON: live cross-tab + cross-device propagation.
  const realtime = usePersistedBooleanState(REALTIME_SYNC_KEY, true)

  if (import.meta.client && !_initialized) {
    _initialized = true
    _client = useSupabaseClient() as unknown as SupabaseClient
    _user = useSupabaseUser() as unknown as Ref<{ sub?: string; id?: string } | null>
    _autoSync = autoSync
    _realtimeRef = realtime
    _syncSecretsRef = syncSecrets

    _localRevision.value = Number(localStorage.getItem(REV_KEY) || '0') || 0
    _lastChecksum.value = localStorage.getItem(CHECKSUM_KEY)
    _accountId.value = localStorage.getItem(ACCOUNT_KEY)
    const last = localStorage.getItem(LAST_KEY)
    _lastSyncedAt.value = last ? Number(last) : null
    let dev = localStorage.getItem(DEVICE_KEY)
    if (!dev) {
      dev = crypto.randomUUID()
      localStorage.setItem(DEVICE_KEY, dev)
    }
    _deviceId.value = dev

    // Mirror the reactive realtime pref into the Nuxt-free flag that crossTab.ts and the
    // workspaces storage listener read (they run outside a setup context).
    watch(realtime, (v) => {
      setRealtimeSyncEnabled(v)
      // Turning realtime on with pending local edits should kick off an auto-push.
      if (v) void maybeAutoPush()
    }, { immediate: true })

    // Toggling "sync credentials" changes what a snapshot contains → push it.
    watch(syncSecrets, () => void maybeAutoPush())

    // Same-tab edit fan-out: refresh the change list immediately (both modes) and
    // schedule a debounced cloud push when realtime sync is on.
    onLocalStoreChange(() => {
      scheduleLocalStatusRefresh()
      scheduleRealtimePush()
    })

    // Cross-tab baseline sync: when another tab on THIS device advances the sync
    // bookkeeping (revision/checksum/account) after a push, adopt it so we don't see
    // ourselves as dirty and redundantly re-push the same content. (A residual race is
    // still handled gracefully by autoConverge.) The workspaces/content blob syncs via
    // its own storage listener; this only carries the `nexow-sync-*` bookkeeping.
    window.addEventListener('storage', (e) => {
      if (!e.key || !e.key.startsWith('nexow-sync-')) return
      _localRevision.value = Number(localStorage.getItem(REV_KEY) || '0') || 0
      _lastChecksum.value = localStorage.getItem(CHECKSUM_KEY)
      _accountId.value = localStorage.getItem(ACCOUNT_KEY)
      const l = localStorage.getItem(LAST_KEY)
      _lastSyncedAt.value = l ? Number(l) : null
      // Recompute the button's state once for the whole burst of keys a single push writes.
      if (_crossTabStatusTimer) clearTimeout(_crossTabStatusTimer)
      _crossTabStatusTimer = setTimeout(() => {
        _crossTabStatusTimer = null
        void refreshStatus()
      }, 250)
    })

    // Surface an "undo" if the last boot's pull replaced local content.
    void getRecoverySnapshot().then((s) => { _recovery.value = s })

    // Seed the Save button's state once on load (populates only if signed in).
    void refreshStatus()

    bindListeners()
  }

  return {
    // state
    status: _status,
    error: _error,
    merge: _merge,
    mergeOpen: _mergeOpen,
    recovery: _recovery,
    localRevision: _localRevision,
    lastSyncedAt: _lastSyncedAt,
    signedIn: _signedIn,
    syncState: _syncState,
    behind: computed(() => _behind.value),
    changes: computed(() => _changes.value),
    changeCount: _changeCount,
    hasPendingChanges: computed(() => _changes.value.some((c) => c.changed)),
    autoSync,
    realtime,
    syncSecrets,
    // lifecycle (called by the auth plugin)
    onSignIn: reconcile,
    onSignOut,
    // user actions
    syncNow: reconcile,
    refreshStatus,
    settleSyncStatus,
    pushNow,
    pullNow,
    onRemoteRevision,
    openMerge,
    reviewChanges,
    revertLocalChanges,
    setMergeChoice,
    setItemChoice,
    applyMerge,
    cancelMerge,
    // merge-sheet master shortcuts
    resolveUseThisDevice,
    resolveUseCloud,
    restoreRecovery,
    dismissRecovery
  }
}

// ---- reconcile resolvers + sign-out ---------------------------------------

/** Merge sheet master shortcut "take everything from the cloud" — force a pull past the
 *  empty-remote guard (reversible via the recovery snapshot). */
async function resolveUseCloud() {
  const meta = _merge.value?.meta ?? null
  _merge.value = null
  clearReconcileSnooze()
  if (meta) await applyPull(meta, { force: true })
}

/** Merge sheet master shortcut "keep everything on this device" — overwrite the cloud,
 *  CAS against the revision we merged from so it lands. */
async function resolveUseThisDevice() {
  const meta = _merge.value?.meta ?? null
  _merge.value = null
  clearReconcileSnooze()
  if (!meta) return
  const { bundle, checksum } = await buildSnapshot(secretsOn())
  await doPush(meta.revision, bundle, checksum)
}

/** Flip one domain's side in the open merge sheet (only conflicts are user-flippable). */
function setMergeChoice(domain: SyncDomain, choice: DomainChoice) {
  if (!_merge.value) return
  _merge.value = { ..._merge.value, choices: { ..._merge.value.choices, [domain]: choice } }
}

/** Flip one widget-domain ITEM's side (phase-2 per-widget resolution). */
function setItemChoice(collection: WidgetItemCollection, id: string, choice: DomainChoice) {
  const ic = _merge.value?.itemChoices
  if (!ic) return
  _merge.value = { ..._merge.value!, itemChoices: { ...ic, [collection]: { ...ic[collection], [id]: choice } } }
}

/** Dismiss the merge sheet without resolving — snooze re-prompts for this tab session. */
function cancelMerge() {
  _merge.value = null
  snoozeReconcile()
  setStatus('idle')
}

/** Whether the merge review modal should be open (writable for v-model:open). */
const _mergeOpen = computed({
  get: () => _merge.value != null,
  set: (v: boolean) => { if (!v) cancelMerge() }
})

/**
 * Assemble the merged snapshot for the given resolved choices, CAS-push it against the
 * cloud revision it was merged from, then import it locally and reload. Reversible — a
 * recovery snapshot of this device is saved first. Returns 'ok' | 'conflict' | 'error'
 * WITHOUT touching `_merge.value`, so both the merge sheet (applyMerge) and the automatic
 * no-conflict convergence (autoConverge) can reuse it — the latter without flashing a
 * sheet. `merged`/`checksum` may be precomputed by the caller to avoid rebuilding.
 */
async function commitMerge(
  meta: SyncMeta,
  local: BackupBundle,
  cloud: BackupBundle,
  choices: Record<SyncDomain, DomainChoice>,
  itemChoices?: WidgetItemChoices,
  pre?: { merged: BackupBundle; checksum: string }
): Promise<'ok' | 'conflict' | 'error'> {
  const id = await liveUid()
  if (!_client || !id) return 'error'
  // Force the connections domain to local when credential sync is off, so a
  // secrets-off device never writes the cloud's credentials into its push.
  const effective = secretsOn() ? choices : { ...choices, connections: 'local' as DomainChoice }
  const merged = pre?.merged ?? buildMergedBundle(local, cloud, effective, itemChoices)
  const checksum = pre?.checksum ?? (await bundleChecksum(merged))
  // Reversible: stash this device before the destructive import (mirrors applyPull).
  if (bundleHasContent(local)) {
    const saved = await saveRecoverySnapshot(local)
    if (saved) _recovery.value = saved
  }
  const upload = await sealForCloud(merged)
  const res = await pushSnapshot({
    client: _client,
    userId: id,
    expectedRevision: meta.revision,
    includeSecrets: secretsOn(),
    deviceId: _deviceId.value,
    bundle: upload,
    checksum
  })
  if (!res.ok) {
    if (res.conflict) return 'conflict'
    fail(res.error)
    return 'error'
  }
  // Cloud accepted the merge → make local match it, adopt, and reload.
  await importBundle(merged)
  setLocalState(res.revision, res.checksum)
  setSyncAccount(id)
  recordBaseline(merged, id, res.revision)
  touchSynced()
  void pruneVaultExcept(upload.credentialRef)
  markPullReload(res.revision)
  if (import.meta.client) window.location.reload()
  return 'ok'
}

/**
 * Resolve a CAS-miss / divergence that has NO genuine per-domain (or per-item) conflict —
 * every difference is one-sided, so no user decision is needed. Called by openMerge in
 * place of showing the sheet. Converges by the cheapest correct path:
 *   - merged == local == cloud → just fast-forward the baseline to the cloud revision
 *     (the common multi-tab redundant-push race: no upload, no reload).
 *   - merged == cloud (we had nothing new) → adopt the cloud via the reversible pull.
 *   - otherwise (local-only, or local+cloud in disjoint domains) → commit the merge.
 */
async function autoConverge(
  meta: SyncMeta,
  id: string,
  local: BackupBundle,
  cloud: BackupBundle,
  states: Record<SyncDomain, DomainState>,
  itemChoices?: WidgetItemChoices
) {
  const merged = buildMergedBundle(local, cloud, defaultChoices(states), itemChoices)
  const [mc, lc, cc] = await Promise.all([
    bundleChecksum(merged),
    bundleChecksum(local),
    bundleChecksum(cloud)
  ])
  if (mc === lc && mc === cc) {
    // Nothing to upload or import — our content already equals the cloud's. Adopt the
    // revision so we stop looking dirty/behind (multi-tab sibling redundant push).
    setLocalState(meta.revision, meta.checksum ?? mc)
    setSyncAccount(id)
    recordBaseline(merged, id, meta.revision)
    touchSynced()
    setStatus('idle')
    _busy = false
    return
  }
  if (mc === lc) {
    // Local already equals the merge (cloud brought nothing we lack) → just push it; no
    // import or reload needed. doPush adopts on success, or re-routes on a fresh CAS miss.
    await doPush(meta.revision, merged, mc)
    return
  }
  if (mc === cc) {
    // Merge introduces only cloud content → adopt it via the reversible pull (+ reload).
    await pullOrConverge(meta)
    return
  }
  // Merge carries local content the cloud lacks → push it (import + reload). commitMerge
  // handles a fresh CAS miss (a third writer) by reporting 'conflict', which we re-evaluate.
  const result = await commitMerge(meta, local, cloud, defaultChoices(states), itemChoices, {
    merged,
    checksum: mc
  })
  if (result === 'conflict') await openMerge(await pullMeta(_client!, id))
}

/**
 * Apply the per-domain merge the user resolved in the sheet. Delegates the push/import/
 * reload to commitMerge; on a fresh CAS miss (a third device pushed meanwhile) it
 * rebuilds the merge against the newer cloud instead of clobbering.
 */
async function applyMerge() {
  const ctx = _merge.value
  if (!ctx) return
  const id = await liveUid()
  if (!_client || !id) return
  setStatus('syncing')
  try {
    const result = await commitMerge(ctx.meta, ctx.local, ctx.cloud, ctx.choices, ctx.itemChoices)
    if (result === 'conflict') {
      // A third device pushed between our fetch and now → re-merge against newer cloud.
      _merge.value = null
      await openMerge(await pullMeta(_client, id))
      return
    }
    if (result === 'ok') _merge.value = null
  } catch (e) {
    fail(e)
  }
}

/** Undo the last cloud adopt: restore the pre-pull snapshot over local state, then
 *  reload. The restored data diverges from the cloud it replaced, so bookkeeping is
 *  reset — the next reconcile lets the user push it back up ("use this device"). */
async function restoreRecovery() {
  const snap = _recovery.value
  if (!snap) return
  setStatus('syncing')
  try {
    await importBundle(await openRecoveryBundle(snap))
    await clearRecoverySnapshot()
    _recovery.value = null
    setLocalState(0, null)
    if (import.meta.client) window.location.reload()
  } catch (e) {
    fail(e)
  }
}

/** Discard the recovery snapshot (the user is happy with the adopted cloud copy). */
async function dismissRecovery() {
  _recovery.value = null
  await clearRecoverySnapshot()
}

function onSignOut() {
  // Keep local data AND the account-scoped baseline (revision + last-synced checksum +
  // account id). Preserving it is what lets a RETURNING sign-in to the SAME account
  // fast-forward silently instead of re-prompting every time — the whole point of the
  // over-triggering fix. Cross-account safety is still guaranteed: `baselineFor()`
  // ignores the baseline whenever the signed-in id doesn't match `_accountId`, so a
  // DIFFERENT account is treated as an unlinked first link (→ reconcile prompt), never
  // a silent clobber. We only clear transient runtime state here.
  _merge.value = null
  _behind.value = false
  _changes.value = []
  clearReconcileSnooze()
  _dirty.value = false
  setStatus('idle')
}
