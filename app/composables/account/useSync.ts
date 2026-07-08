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
  bundleHasContent,
  bundleHasSyncableState,
  pullMeta,
  pushSnapshot,
  pullSnapshot,
  type SyncMeta
} from '~/sync'
import { decideReconcile } from '~/sync/reconcile'
import { sealForCloud, openFromCloud } from '~/sync/credentials'
import { exportBundle, importBundle } from '~/backup'
import {
  saveRecoverySnapshot,
  getRecoverySnapshot,
  openRecoveryBundle,
  clearRecoverySnapshot,
  type RecoverySnapshot
} from '~/backup/recovery'

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'reconcile'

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
const _reconcile = ref<SyncMeta | null>(null)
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
let _syncSecretsRef: Ref<boolean> | null = null
let _busy = false
let _initialized = false
let _listenersBound = false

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
function convergeToRevision(meta: SyncMeta) {
  console.warn('[nexow] sync: refusing a repeat pull-reload for revision', meta.revision, '— converging instead')
  setLocalState(meta.revision, meta.checksum ?? null)
  const id = uid()
  if (id) setSyncAccount(id)
  touchSynced()
  setStatus('idle')
  _busy = false
}

/** Pull the cloud snapshot, unless we already pulled + reloaded this exact revision this
 *  session — in which case converge (no reload) so we can never loop. */
async function pullOrConverge(meta: SyncMeta) {
  if (alreadyPulledReload(meta.revision)) {
    convergeToRevision(meta)
    return
  }
  await applyPull(meta)
}

/** Surface a reconcile choice unless the user dismissed it this session. */
function offerReconcile(meta: SyncMeta | null) {
  if (!meta || reconcileSnoozed()) {
    setStatus('idle')
    _busy = false
    return
  }
  _reconcile.value = meta
  setStatus('reconcile')
  _busy = false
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
      touchSynced()
      setStatus('idle')
      // Best-effort GC of superseded ciphertext rows now that this snapshot is live.
      void pruneVaultExcept(upload.credentialRef)
    } else if (res.conflict) {
      // Another device pushed since our revision → offer a reconcile choice.
      offerReconcile(await pullMeta(_client, id))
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
        // Cloud is empty but we hold real data → don't wipe. Surface a reconcile
        // choice: the user can push this device up, or explicitly accept the empty
        // cloud (resolveUseCloud → a forced pull).
        offerReconcile(meta)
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
        touchSynced()
        setStatus('idle')
        break
      case 'pull':
        await pullOrConverge(meta!) // server newer → pull + reload (loop-guarded, empty-remote-guarded)
        break
      case 'prompt':
        offerReconcile(meta) // true divergence (both sides changed) → let the user pick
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
  const id = await liveUid()
  if (!_client || !id || _busy || _reconcile.value || reconcileSnoozed()) return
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
    const pending = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    _dirty.value = pending
    if (!pending) return
    if (!autoOn()) return // manual mode — leave it dirty for the user's "Save to cloud"
    // Only auto-push against a baseline that belongs to THIS account; otherwise let the
    // full reconcile establish/adopt first (avoids CASing with a stale foreign revision).
    if (_accountId.value !== id) return
    await doPush(_localRevision.value, bundle, checksum)
  } catch (e) {
    fail(e)
  }
}

/** Explicit "Save to cloud now": push local changes regardless of the auto-sync
 *  setting. A concurrent cloud edit turns this into a CAS miss → the reconcile prompt,
 *  which is correct (both sides changed = a genuine conflict). */
async function pushNow() {
  const id = await liveUid()
  if (!_client || !id || _busy) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    if (checksum === _lastChecksum.value || !bundleHasSyncableState(bundle)) {
      _dirty.value = false
      setStatus('idle')
      return
    }
    await doPush(baselineFor(id).revision, bundle, checksum)
  } catch (e) {
    fail(e)
  }
}

/** Cheap metadata check; pull/push only when decideReconcile says so. */
async function onFocusPull() {
  // Returning to a backgrounded tab is the classic expired-token moment; refresh so the
  // metadata read (and any resulting pull) is authenticated instead of silently no-op'ing.
  const id = await liveUid()
  if (!_client || !id || !autoOn() || _busy || _reconcile.value || reconcileSnoozed()) return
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
        touchSynced()
        setStatus('idle')
        break
      case 'prompt':
        offerReconcile(meta)
        break
      default:
        setStatus('idle')
    }
  } catch (e) {
    fail(e)
  }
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

export function useSync() {
  const autoSync = usePersistedBooleanState(AUTO_KEY, true)
  const syncSecrets = usePersistedBooleanState(SECRETS_KEY, false)

  if (import.meta.client && !_initialized) {
    _initialized = true
    _client = useSupabaseClient() as unknown as SupabaseClient
    _user = useSupabaseUser() as unknown as Ref<{ sub?: string; id?: string } | null>
    _autoSync = autoSync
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

    // Toggling "sync credentials" changes what a snapshot contains → push it.
    watch(syncSecrets, () => void maybeAutoPush())

    // Surface an "undo" if the last boot's pull replaced local content.
    void getRecoverySnapshot().then((s) => { _recovery.value = s })

    bindListeners()
  }

  return {
    // state
    status: _status,
    error: _error,
    reconcile: _reconcile,
    recovery: _recovery,
    localRevision: _localRevision,
    lastSyncedAt: _lastSyncedAt,
    hasPendingChanges: computed(() => _dirty.value),
    autoSync,
    syncSecrets,
    // lifecycle (called by the auth plugin)
    onSignIn: reconcile,
    onSignOut,
    // user actions
    syncNow: reconcile,
    pushNow,
    resolveUseThisDevice,
    resolveUseCloud,
    dismissReconcile,
    restoreRecovery,
    dismissRecovery
  }
}

// ---- reconcile resolvers + sign-out ---------------------------------------

async function resolveUseCloud() {
  const meta = _reconcile.value
  _reconcile.value = null
  clearReconcileSnooze()
  // The user explicitly chose the cloud copy — force the pull past the empty-remote
  // guard (they may be intentionally adopting an empty/reset cloud).
  if (meta) await applyPull(meta, { force: true })
}

async function resolveUseThisDevice() {
  const meta = _reconcile.value
  _reconcile.value = null
  clearReconcileSnooze()
  if (!meta) return
  const { bundle, checksum } = await buildSnapshot(secretsOn())
  // Overwrite the cloud: CAS against the CURRENT server revision so it lands.
  await doPush(meta.revision, bundle, checksum)
}

function dismissReconcile() {
  _reconcile.value = null
  snoozeReconcile()
  setStatus('idle')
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
  _reconcile.value = null
  clearReconcileSnooze()
  _dirty.value = false
  setStatus('idle')
}
