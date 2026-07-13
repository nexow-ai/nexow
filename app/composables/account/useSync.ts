// Cloud-sync orchestration (last-write-wins snapshots).
//
// The singleton that drives app/sync/index.ts around the auth lifecycle:
//   - onSignIn  → reconcile local vs. cloud (establish, adopt, pull, push, or ask)
//   - auto-push → on a debounce/interval + when the tab is hidden, if a fresh checksum
//                 shows local state changed since the last sync
//   - focus-pull→ when the tab becomes visible, pull if the cloud moved ahead
//   - conflict  → a CAS miss or a divergent first-link surfaces a merge sheet
//
// This file is the ORCHESTRATOR — the I/O and the control flow. The pieces it stands on
// live next door and are testable on their own:
//   ~/sync/reconcile — decideReconcile: the pure branch policy (establish/adopt/pull/…)
//   ~/sync/state     — the reactive singleton + the bookkeeping setters
//   ~/sync/session   — uid() / liveUid(): the auth gate every network call goes through
//   ~/sync/guards    — the anti-loop / anti-nag guards
//   ~/sync/merge     — the 3-way domain + per-item merge
//
// Dirtiness is derived by hashing exportBundle() (the one module that already knows the
// whole state graph) rather than instrumenting every write path — most writes bypass the
// storage funnels, so a hash compare is the reliable signal. bundleChecksum deliberately
// ignores runtime telemetry and ephemeral chrome; see the note there.

import { watch, computed } from 'vue'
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
import { baselineForAccount, diffAgainstBaseline, hasMeaningfulChanges, type SyncBaseline } from '~/sync/baseline'
import {
  classifyDomains,
  buildMergedBundle,
  defaultChoices,
  classifyItems,
  defaultItemChoices,
  WIDGET_ITEM_COLLECTIONS,
  type DomainState,
  type DomainChoice,
  type WidgetItemChoices,
  type WidgetItemCollection
} from '~/sync/merge'
import {
  widgetHashes,
  libraryHashes,
  groupHashes,
  hashString,
  DOMAIN_ORDER,
  domainHashes,
  type SyncDomain
} from '~/sync/domains'
import { rehydrateWorkspace } from '~/composables/account/rehydrateWorkspace'
import { onLocalStoreChange } from '~/utils/persistence/crossTab'
import { REALTIME_SYNC_KEY, setRealtimeSyncEnabled } from '~/sync/realtimePref'
import {
  saveRecoverySnapshot,
  listRecoverySnapshots,
  openRecoveryBundle,
  clearRecoverySnapshot,
  type RecoverySnapshot
} from '~/backup/recovery'
import { wasImportTorn, clearImportTornMarker } from '~/backup'
import { setSyncSession, syncClient, uid, liveUid, userRef } from '~/sync/session'
import {
  reconcileSnoozed,
  clearReconcileSnooze,
  markPullReload,
  alreadyPulledReload,
  establishDeclined,
  declineEstablish,
  clearEstablishDecline
} from '~/sync/guards'
import {
  AUTO_KEY,
  SECRETS_KEY,
  status as _status,
  error as _error,
  merge as _merge,
  behind as _behind,
  changes as _changes,
  recovery as _recovery,
  recoveries as _recoveries,
  importTorn as _importTorn,
  localRevision as _localRevision,
  lastChecksum as _lastChecksum,
  lastSyncedAt as _lastSyncedAt,
  deviceId as _deviceId,
  accountId as _accountId,
  dirty as _dirty,
  establish as _establish,
  establishOpen,
  isBusy,
  setBusy,
  setSyncPrefs,
  secretsOn,
  autoOn,
  realtimeOn,
  setStatus,
  setLocalState,
  setSyncAccount,
  baselineFor,
  touchSynced,
  recordBaseline,
  fail,
  cancelMerge,
  hydrateFromStorage,
  rehydrateBookkeeping,
  resetRuntimeState,
  changeCount,
  hasPendingChanges,
  mergeOpen,
  syncStateFor,
  type MergeContext,
  type PushOutcome
} from '~/sync/state'

export type { SyncStatus, SyncState, PushOutcome, MergeContext } from '~/sync/state'

const AUTO_PUSH_INTERVAL_MS = 20_000
// Realtime auto-push: how long after an edit settles before pushing to the cloud, so a
// drag/generate burst collapses into one push (the local persist already debounces 200ms).
const REALTIME_PUSH_DEBOUNCE_MS = 1_500

let _initialized = false
let _listenersBound = false
// Trailing-debounce timer for the realtime cloud push (edit-driven).
let _realtimePushTimer: ReturnType<typeof setTimeout> | null = null
// Collapses the burst of `nexow-sync-*` storage events one sibling-tab push emits into a
// single status refresh.
let _crossTabStatusTimer: ReturnType<typeof setTimeout> | null = null
// Trailing-debounce for the local-only change list refresh (edit-driven, no network).
let _localStatusTimer: ReturnType<typeof setTimeout> | null = null

// ---- scheduling ------------------------------------------------------------

/** Push to the cloud shortly after an edit settles, when Realtime sync is on. Trailing-
 *  debounced so an edit burst collapses into one push. Reuses maybeAutoPush, so every
 *  anti-wipe / CAS / token guard still applies. */
function scheduleRealtimePush(): void {
  if (!import.meta.client || !realtimeOn()) return
  if (_realtimePushTimer) clearTimeout(_realtimePushTimer)
  _realtimePushTimer = setTimeout(() => {
    _realtimePushTimer = null
    void maybeAutoPush()
  }, REALTIME_PUSH_DEBOUNCE_MS)
}

/** Recompute the per-domain change list and dirty flag locally (no network). Cheap enough
 *  to run on every edit so the Save button tracks changes in real time. */
async function refreshLocalStatus(): Promise<void> {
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

/** Trailing-debounce the local status refresh so an edit burst collapses into one diff. */
function scheduleLocalStatusRefresh(): void {
  if (!import.meta.client) return
  if (_localStatusTimer) clearTimeout(_localStatusTimer)
  _localStatusTimer = setTimeout(() => {
    _localStatusTimer = null
    void refreshLocalStatus()
  }, 300)
}

function bindListeners(): void {
  if (_listenersBound || !import.meta.client) return
  _listenersBound = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void maybeAutoPush()
    else void onFocusPull()
  })
  // Best-effort flush on unload (can't await; catches most same-session edits).
  window.addEventListener('beforeunload', () => void maybeAutoPush())
  window.setInterval(() => void maybeAutoPush(), AUTO_PUSH_INTERVAL_MS)

  // Cross-tab baseline sync: when another tab on THIS device advances the sync
  // bookkeeping (revision/checksum/account) after a push, adopt it so we don't see
  // ourselves as dirty and redundantly re-push the same content. (A residual race is
  // still handled gracefully by autoConverge.) The workspaces/content blob syncs via its
  // own storage listener; this only carries the `nexow-sync-*` bookkeeping.
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('nexow-sync-')) return
    rehydrateBookkeeping()
    // Recompute the button's state once for the whole burst of keys a single push writes.
    if (_crossTabStatusTimer) clearTimeout(_crossTabStatusTimer)
    _crossTabStatusTimer = setTimeout(() => {
      _crossTabStatusTimer = null
      void refreshStatus()
    }, 250)
  })
}

// ---- merge sheet -----------------------------------------------------------

/**
 * Open the per-domain merge sheet for a genuine divergence (both sides changed).
 * Downloads + unseals the cloud snapshot, classifies each domain against the last-synced
 * baseline, and stages default choices (auto-resolve non-conflicts). No-ops when the user
 * snoozed the prompt this tab session. Respects the local secrets policy: a secrets-off
 * device never adopts the cloud's connections.
 */
async function openMerge(meta: SyncMeta | null, opts?: { forceSheet?: boolean }): Promise<void> {
  if (!meta || reconcileSnoozed()) {
    setStatus('idle')
    setBusy(false)
    return
  }
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) {
    setStatus('idle')
    setBusy(false)
    return
  }
  setStatus('syncing')
  try {
    const cloud = await fetchCloudBundle(client, meta, { unseal: openFromCloud })
    const { bundle: local } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    const states = classifyDomains(base, local, cloud)
    if (!secretsOn()) states.connections = 'unchanged'

    // classifyDomains marks lh===ch as 'unchanged' even when both sides moved since the
    // baseline — which leaves the review sheet empty while the popover still lists edits.
    // Re-derive those domains from per-side baseline diffs when force-reviewing.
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

    // Expand the widgets domain into a per-ITEM classification (widgets / library / groups)
    // so it always merges item by item rather than being taken whole from one side. Only one
    // side touched an item → auto; both touched → local wins automatically, and the sheet can
    // surface it if the user goes looking.
    const localHashes = { widgets: widgetHashes(local), library: libraryHashes(local), groups: groupHashes(local) }
    const cloudHashes = { widgets: widgetHashes(cloud), library: libraryHashes(cloud), groups: groupHashes(cloud) }
    const baseHashes = { widgets: base?.widgets, library: base?.library, groups: base?.groups }
    const itemStates: MergeContext['itemStates'] = { widgets: {}, library: {}, groups: {} }
    const itemChoices: WidgetItemChoices = { widgets: {}, library: {}, groups: {} }
    for (const col of WIDGET_ITEM_COLLECTIONS) {
      itemStates[col] = classifyItems(baseHashes[col], localHashes[col], cloudHashes[col])
      itemChoices[col] = defaultItemChoices(itemStates[col])
    }

    // MERGE, DON'T ASK. Signing in should not interrogate you about your own data.
    //
    // Every difference now resolves on its own: widgets/library/groups merge per item, the
    // settings+layout map merges per key, and the workspace tree is unioned by id so neither
    // side's screens are ever dropped. What's left — the same item edited on both sides since
    // the last sync — takes this device's version, which is the one the user is looking at.
    // Nothing is lost either way: the cloud's copy stays in its snapshot, and the pre-merge
    // local state goes to the recovery history.
    //
    // The sheet still exists for when the user WANTS it (the header's "Review changes", or the
    // action on a failed-sync toast) — that's `forceSheet`. It is no longer a gate you have to
    // clear to finish logging in.
    if (!opts?.forceSheet) {
      await autoConverge(meta, id, local, cloud, states, itemChoices, base)
      return
    }

    _merge.value = { meta, local, cloud, states, choices: defaultChoices(states), itemStates, itemChoices }
    setStatus('reconcile')
    setBusy(false)
  } catch (e) {
    // The metadata references a snapshot object that no longer exists (pruned by a race or
    // RLS-hidden). Mirror applyPull's missingObject branch: converge to idle quietly rather
    // than spamming a "Sync failed — Object not found" toast on every auto-push tick. A
    // later push re-creates the object and the next reconcile resolves it.
    if (isMissingStorageObject(e)) {
      if (opts?.forceSheet) {
        notify({ level: 'warn', title: 'Could not load cloud snapshot', description: 'Try saving again in a moment.' })
      }
      setStatus('idle')
      setBusy(false)
      return
    }
    fail(e)
  }
}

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
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) return 'error'
  // Force the connections domain to local when credential sync is off, so a secrets-off
  // device never writes the cloud's credentials into its push.
  const effective = secretsOn() ? choices : { ...choices, connections: 'local' as DomainChoice }
  const merged = pre?.merged ?? buildMergedBundle(local, cloud, effective, itemChoices)
  const checksum = pre?.checksum ?? (await bundleChecksum(merged))
  // Reversible: stash this device before the destructive import (mirrors applyPull). A failed
  // stash means the merge would be irreversible — abandon it rather than destroy data we
  // couldn't give back. Reported as 'error' so the sheet surfaces it instead of closing.
  if (bundleHasContent(local)) {
    const saved = await saveRecoverySnapshot(local, 'merge')
    if (!saved) {
      fail('Could not save a recovery copy of this device, so the merge was not applied. Free up some storage and try again.')
      return 'error'
    }
    await refreshRecoveries()
  }
  const upload = await sealForCloud(merged)
  const res = await pushSnapshot({
    client,
    userId: id,
    expectedRevision: meta.revision,
    includeSecrets: secretsOn(),
    deviceId: _deviceId.value,
    bundle: upload,
    checksum
  })
  if (!res.ok) {
    if (res.conflict) return 'conflict'
    failMerge(res.error)
    return 'error'
  }
  // The cloud accepted the merge → make local match it and adopt the new revision.
  await importBundle(merged)
  setLocalState(res.revision, res.checksum)
  setSyncAccount(id)
  recordBaseline(merged, id, res.revision)
  touchSynced()
  void pruneVaultExcept(upload.credentialRef)
  markPullReload(res.revision)

  // Re-read every in-memory singleton from the storage we just rewrote, INSTEAD of reloading
  // the page. A merge that happens on sign-in used to blow the whole app away and boot it
  // again — which is what made an ordinary sync feel like an incident. rehydrateWorkspace is
  // the same path an account switch uses, so this is a well-travelled road.
  //
  // The cloud has ALREADY accepted the merge at this point, so nothing below may throw its way
  // out: a failure here is a display problem, not a data problem. If the in-memory refresh
  // falls over we fall back to the old behaviour — reload the page, which re-reads everything
  // by definition — rather than leaving the app rendering stale state.
  _merge.value = null
  try {
    await rehydrateWorkspace()
  } catch (e) {
    console.warn('[nexow] merge applied; in-memory refresh failed — reloading instead', e)
    if (import.meta.client) window.location.reload()
    return 'ok'
  }
  // Explicitly, not as a side effect of rehydrateWorkspace's resetRuntimeState(). Leaving the
  // status on 'syncing' would leave isBusy() true forever, and every later push, pull and
  // reconcile silently no-ops behind that guard — the sync would look alive and be dead.
  setStatus('idle')
  setBusy(false)
  notify({
    level: 'success',
    title: 'Synced',
    description: 'This device and the cloud are merged.',
    duration: 2000 // routine and correct — say so and get out of the way
  })
  return 'ok'
}

/**
 * A sync we could not complete on our own. Unlike a routine failure this one is ACTIONABLE, so
 * it stays up long enough to read and carries a way in: the merge sheet, where the user can see
 * exactly what diverged and settle it by hand. If the automatic merge is doing its job this is
 * a path nobody should ever walk.
 */
function failMerge(err?: string): void {
  _error.value = err ?? 'Sync failed'
  setStatus('error')
  setBusy(false)
  notify({
    level: 'error',
    title: 'Could not sync with the cloud',
    description: err ?? 'Your work is safe on this device. Open the review to see what differs.',
    duration: 12_000,
    force: true,
    actions: [{ label: 'See what happened', onClick: () => void reviewChanges() }]
  })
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
  itemChoices?: WidgetItemChoices,
  base?: SyncBaseline | null
): Promise<void> {
  // autoLocal: merge the settings/layout map per KEY and union the workspace tree by id,
  // rather than adopting one side's map wholesale — which would delete the other side's
  // screens. This is what makes an unattended merge safe enough to run without asking.
  const merged = buildMergedBundle(local, cloud, defaultChoices(states), itemChoices, {
    baseKeys: base?.localKeys,
    hash: hashString,
    autoLocal: true
  })
  const [mc, lc, cc] = await Promise.all([bundleChecksum(merged), bundleChecksum(local), bundleChecksum(cloud)])
  if (mc === lc && mc === cc) {
    // Nothing to upload or import — our content already equals the cloud's. Adopt the
    // revision so we stop looking dirty/behind (multi-tab sibling redundant push).
    setLocalState(meta.revision, meta.checksum ?? mc)
    setSyncAccount(id)
    recordBaseline(merged, id, meta.revision)
    touchSynced()
    setStatus('idle')
    setBusy(false)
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
  const result = await commitMerge(meta, local, cloud, defaultChoices(states), itemChoices, { merged, checksum: mc })
  if (result === 'conflict') await openMerge(await pullMeta(syncClient()!, id))
}

/**
 * Apply the per-domain merge the user resolved in the sheet. Delegates the push/import/
 * reload to commitMerge; on a fresh CAS miss (a third device pushed meanwhile) it rebuilds
 * the merge against the newer cloud instead of clobbering.
 */
async function applyMerge(): Promise<void> {
  const ctx = _merge.value
  if (!ctx) return
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) return
  setStatus('syncing')
  try {
    const result = await commitMerge(ctx.meta, ctx.local, ctx.cloud, ctx.choices, ctx.itemChoices)
    if (result === 'conflict') {
      // A third device pushed between our fetch and now → re-merge against newer cloud.
      _merge.value = null
      await openMerge(await pullMeta(client, id))
      return
    }
    if (result === 'ok') _merge.value = null
  } catch (e) {
    fail(e)
  }
}

/** Flip one domain's side in the open merge sheet (only conflicts are user-flippable). */
function setMergeChoice(domain: SyncDomain, choice: DomainChoice): void {
  if (!_merge.value) return
  _merge.value = { ..._merge.value, choices: { ..._merge.value.choices, [domain]: choice } }
}

/** Flip one widget-domain ITEM's side (per-widget resolution). */
function setItemChoice(collection: WidgetItemCollection, id: string, choice: DomainChoice): void {
  const ic = _merge.value?.itemChoices
  if (!ic) return
  _merge.value = { ..._merge.value!, itemChoices: { ...ic, [collection]: { ...ic[collection], [id]: choice } } }
}

/** Merge sheet master shortcut "take everything from the cloud" — force a pull past the
 *  empty-remote guard (reversible via the recovery snapshot). */
async function resolveUseCloud(): Promise<void> {
  const meta = _merge.value?.meta ?? null
  _merge.value = null
  clearReconcileSnooze()
  if (meta) await applyPull(meta, { force: true })
}

/** Merge sheet master shortcut "keep everything on this device" — overwrite the cloud,
 *  CAS against the revision we merged from so it lands. */
async function resolveUseThisDevice(): Promise<void> {
  const meta = _merge.value?.meta ?? null
  _merge.value = null
  clearReconcileSnooze()
  if (!meta) return
  const { bundle, checksum } = await buildSnapshot(secretsOn())
  await doPush(meta.revision, bundle, checksum)
}

// ---- core operations -------------------------------------------------------

async function doPush(expected: number, bundle: BackupBundle, checksum: string): Promise<void> {
  // Authoritative auth gate right before the Storage upload + CAS RPC: a stale token here
  // is what produced the RLS-403 on `<uid>/<rev>.json`. liveUid refreshes it or returns
  // null, in which case we skip silently rather than fire a doomed request.
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) return
  setStatus('syncing')
  try {
    // Seal plaintext credentials into the encrypted server vault, replacing them with an
    // opaque ref, BEFORE the snapshot leaves the browser. Throws (→ sync error) if
    // credential sync was requested but the vault is unreachable — we never fall back to
    // uploading plaintext. The checksum stays that of the UNSEALED bundle.
    const upload = await sealForCloud(bundle)
    const res = await pushSnapshot({
      client,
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
      // Record the baseline from the UNSEALED bundle we just pushed (not `upload`, whose
      // credentials are vaulted) so later diffs/merges compare like-for-like.
      recordBaseline(bundle, id, res.revision)
      touchSynced()
      setStatus('idle')
      // Best-effort GC of superseded ciphertext rows now that this snapshot is live.
      void pruneVaultExcept(upload.credentialRef)
    } else if (res.conflict) {
      // Another device pushed since our revision → both sides changed → open the merge.
      await openMerge(await pullMeta(client, id))
    } else {
      fail(res.error)
    }
  } catch (e) {
    fail(e)
  }
}

/** Best-effort GC of superseded credential-vault rows after a successful push. Keeps only
 *  the row the just-uploaded snapshot references (older rows belong to snapshots that are
 *  themselves being pruned), holding the vault at ~one row per user. Uses the owner's
 *  RLS-scoped select+delete — no service role needed. Never throws. */
async function pruneVaultExcept(keepRef: string | undefined): Promise<void> {
  const client = syncClient()
  const id = uid()
  if (!client || !id || !keepRef) return
  try {
    const { data } = await client.from('sync_credentials').select('id').eq('user_id', id)
    const stale = ((data ?? []) as { id: string }[]).map((r) => r.id).filter((rid) => rid !== keepRef)
    if (stale.length) await client.from('sync_credentials').delete().in('id', stale)
  } catch (e) {
    console.warn('[nexow] could not prune superseded sync credentials', e)
  }
}

async function applyPull(meta: SyncMeta, opts?: { force?: boolean }): Promise<void> {
  // Refresh the token before the Storage download, else RLS reports the (existing) object
  // as "Object not found". Skip quietly when there is no recoverable session.
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) return
  setStatus('syncing')
  try {
    // Capture this device's FULL state (incl. secrets — it never leaves the browser)
    // BEFORE the destructive import, so adopting the cloud is REVERSIBLE: if the cloud copy
    // was empty/wrong, the user restores this snapshot in one click. This is what makes
    // "Use the cloud" safe to force past the empty-remote guard.
    const localBundle = await exportBundle({ includeSecrets: true })
    const localHasContent = bundleHasContent(localBundle)
    if (localHasContent) {
      // saveRecoverySnapshot seals credentials under the device key; keep the SEALED record
      // in memory (never the plaintext bundle we just exported).
      const saved = await saveRecoverySnapshot(localBundle, opts?.force ? 'revert' : 'pull')
      if (!saved) {
        // The safety copy FAILED (quota, a dead DB). Adopting the cloud is a clean-replace,
        // so without it this pull is irreversible — refuse rather than destroy data we can't
        // give back. The cloud copy isn't going anywhere; the user can retry after freeing
        // space, or export a backup file first.
        fail('Could not save a recovery copy of this device, so the cloud snapshot was not applied. Free up some storage and try again.')
        return
      }
      await refreshRecoveries()
    }
    // Guard the destructive import: refuse to REPLACE populated local with an EMPTY remote
    // (the poisoned-cloud scenario). Only guard when local has data — pulling empty over
    // empty is harmless — and never when the user explicitly chose "use cloud" (force),
    // which is now safe because the recovery snapshot above is saved.
    const refuseEmpty = !opts?.force && localHasContent
    const res = await pullSnapshot(client, meta, { refuseEmpty, unseal: openFromCloud })
    if (!res.ok) {
      if (res.refusedEmpty) {
        // Cloud is empty but we hold real data → don't wipe. Open the merge: every populated
        // domain classifies as local-only, so confirming pushes this device up; the user can
        // still choose the empty cloud per domain if they mean to.
        await openMerge(meta)
        return
      }
      if (res.missingObject) {
        // Metadata references a blob that no longer exists (deleted object or RLS hiding
        // it). Not a user-facing failure — skip quietly so the 20s auto-push loop doesn't
        // spam error toasts or re-open the reconcile modal.
        setStatus('idle')
        setBusy(false)
        return
      }
      fail(res.error)
      return
    }
    // Adopt the pulled revision BEFORE reload so we boot already in sync.
    setLocalState(meta.revision, meta.checksum ?? null)
    setSyncAccount(id)
    // Fingerprint the freshly-imported cloud content as the new baseline (exportBundle reads
    // storage, which pullSnapshot just replaced). Best-effort: a post-reload adopt backfills
    // it if this throws.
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

/**
 * Adopt a pulled revision WITHOUT reloading. Used to break a pull→reload loop: we've
 * already imported this revision's content in a prior boot this session, so all that's left
 * is to record it as our baseline and settle into a stable no-op. The next boot's reconcile
 * then sees a matching (or fast-forwardable) baseline instead of re-pulling.
 */
async function convergeToRevision(meta: SyncMeta): Promise<void> {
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
  setBusy(false)
}

/** Pull the cloud snapshot, unless we already pulled + reloaded this exact revision this
 *  session — in which case converge (no reload) so we can never loop. */
async function pullOrConverge(meta: SyncMeta): Promise<void> {
  if (alreadyPulledReload(meta.revision)) {
    await convergeToRevision(meta)
    return
  }
  await applyPull(meta)
}

// ---- scenario 1: establish -------------------------------------------------

/**
 * Seed an empty cloud from this device.
 *
 * When the device carries real WORK (widgets/library/groups/connections) we ASK first,
 * rather than silently uploading an anonymous session into the account someone just signed
 * into — that snapshot then becomes the source of truth every other device pulls, so it
 * deserves a deliberate yes. Settings-only state (theme/language/layout) seeds silently:
 * there's nothing meaningful to lose and a modal for "your theme" is pure friction.
 *
 * A decline is remembered per account (durably — see guards.ts) so we never nag again; the
 * user can still push whenever they like from the Save button, which clears the decline.
 */
async function establishOrAsk(id: string, bundle: BackupBundle, checksum: string): Promise<void> {
  if (!bundleHasContent(bundle)) {
    await doPush(0, bundle, checksum) // settings-only → just seed it
    return
  }
  if (establishDeclined(id)) {
    setStatus('idle')
    setBusy(false)
    return
  }
  _establish.value = { bundle, checksum }
  setStatus('idle')
  setBusy(false)
}

/** "Yes, save my work to the cloud" — seed from revision 0. */
async function confirmEstablish(): Promise<void> {
  const ctx = _establish.value
  _establish.value = null
  if (!ctx) return
  clearEstablishDecline()
  await doPush(0, ctx.bundle, ctx.checksum)
}

/** "No, keep this device local" — remember it so we never ask this account again. */
function dismissEstablish(): void {
  _establish.value = null
  const id = uid()
  if (id) declineEstablish(id)
  setStatus('idle')
}

// ---- reconcile + flows -----------------------------------------------------

/** Full reconcile: establish / adopt / pull / push / or ask. Used on sign-in and by the
 *  manual "Sync now". The branch policy lives in the pure `decideReconcile`
 *  (app/sync/reconcile.ts, unit-tested there); this only performs the I/O. */
async function reconcile(): Promise<void> {
  if (isAccountSwitchInProgress()) return
  // Refresh first so `pullMeta` reads the real server row (a stale token would make it look
  // like a never-synced account and mis-branch the reconcile into 'establish').
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy()) return
  clearReconcileSnooze()
  setStatus('syncing')
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const meta = await pullMeta(client, id)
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
        await establishOrAsk(id, bundle, checksum) // seed the cloud from this device (asks first if it holds work)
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

/** Refresh the dirty flag and, when auto-sync is on, push local changes up. Always
 *  recomputes `_dirty` (even with auto-sync OFF) so the manual "Save to cloud" affordance
 *  knows there's something to save. */
async function maybeAutoPush(): Promise<void> {
  if (isAccountSwitchInProgress()) return
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy() || _merge.value || _establish.value || reconcileSnoozed()) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    // A push is only meaningful when the snapshot changed AND holds something worth sending.
    // Never AUTO-push a snapshot with NOTHING in it — not even settings. A fully empty local
    // is almost always transient (fresh reload, cleared storage, a second profile) and
    // pushing it would bump the cloud revision. We DO allow a settings-only push
    // (theme/language/layout with no widget yet) so those sync; the anti-wipe guarantee
    // still holds because pushSnapshot reports the STRICT bundleHasContent as p_has_content,
    // so the server refuses this push if it would overwrite a populated snapshot (a
    // cleared-out device can't wipe the cloud — it gets a conflict and pulls its data back
    // instead). A genuine "delete everything" reaches the cloud only via an explicit action,
    // never the 20s autosave.
    //
    // Refresh the popover's per-domain change list locally (no network) on every tick, so
    // the Save button reflects meaningful edits even when auto-sync is off.
    _changes.value = diffAgainstBaseline(bundle, baselineForAccount(id))
    const pending = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    _dirty.value = pending
    if (!pending) return
    // Auto-push when EITHER background auto-sync or realtime sync is on; otherwise stay
    // dirty for the user's manual "Save to cloud".
    if (!autoOn() && !realtimeOn()) return
    // Only auto-push against a baseline that belongs to THIS account; otherwise let the full
    // reconcile establish/adopt first (avoids CASing with a stale foreign revision).
    if (_accountId.value !== id) return
    await doPush(_localRevision.value, bundle, checksum)
  } catch (e) {
    fail(e)
  }
}

/** Recompute changes / behind / dirty from live storage vs the persisted baseline. */
async function settleSyncStatus(): Promise<void> {
  const id = uid()
  if (!id) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const base = baselineForAccount(id)
    _changes.value = diffAgainstBaseline(bundle, base)
    _dirty.value = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    const client = syncClient()
    if (client) {
      const live = await liveUid()
      if (live) {
        const meta = await pullMeta(client, live)
        _behind.value = !!meta && meta.revision > baselineFor(live).revision
      }
    }
  } catch {
    /* advisory */
  }
}

/**
 * Metadata-only status refresh for the Save button — recompute the local per-domain change
 * list and whether the cloud moved ahead of our baseline. No writes, so it's safe in manual
 * mode. Called on tab-focus, when the Save popover opens, and after a push. Skips quietly
 * (no toast) when there's no live session.
 */
async function refreshStatus(): Promise<void> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy() || _merge.value) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const baseline = baselineFor(id)
    _changes.value = diffAgainstBaseline(bundle, baselineForAccount(id))
    _dirty.value = checksum !== _lastChecksum.value && bundleHasSyncableState(bundle)
    const meta = await pullMeta(client, id)
    _behind.value = !!meta && meta.revision > baseline.revision
  } catch {
    /* status is advisory — a failed refresh just leaves the last-known state */
  }
}

/** Explicit "Save to cloud now": push local changes regardless of the auto-sync setting. A
 *  concurrent cloud edit turns this into a CAS miss → the reconcile prompt, which is correct
 *  (both sides changed = a genuine conflict). */
async function pushNow(): Promise<PushOutcome> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy()) return 'failed'
  // Pushing on purpose IS consent to seed the cloud — forget any earlier "keep it local".
  clearEstablishDecline()
  _establish.value = null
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

/** On tab-focus: always refresh the button state; in AUTO mode also act on the cloud
 *  (pull/push/adopt/merge). Manual mode reflects state but never writes. */
async function onFocusPull(): Promise<void> {
  // Returning to a backgrounded tab is the classic expired-token moment; refresh so the
  // metadata read (and any resulting pull) is authenticated instead of silently no-op'ing.
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy() || _merge.value || _establish.value || reconcileSnoozed()) return
  await refreshStatus()
  if (!autoOn()) return
  try {
    const { bundle, checksum } = await buildSnapshot(secretsOn())
    const meta = await pullMeta(client, id)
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
        await establishOrAsk(id, bundle, checksum)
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
async function pullNow(): Promise<void> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy()) return
  try {
    const meta = await pullMeta(client, id)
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
 * We clear any reconcile snooze first — the user is explicitly asking to review, so a sheet
 * they dismissed earlier this session must not suppress the one they just requested.
 * forceSheet ensures every changed domain is listed even when there is no genuine per-item
 * conflict.
 */
async function reviewChanges(): Promise<void> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id) return
  clearReconcileSnooze()
  // User-initiated review must not be silently dropped behind a background sync tick.
  if (_status.value === 'syncing') setStatus('idle')
  setBusy(false)
  const meta = await pullMeta(client, id)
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
async function revertLocalChanges(): Promise<void> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy()) return
  clearReconcileSnooze()
  try {
    const meta = await pullMeta(client, id)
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
 * A peer device pushed a new revision (Realtime UPDATE on user_sync). Refresh the badge,
 * then — if this device has nothing unsynced to lose — fast-forward pull so it goes live
 * ("Live after Save").
 *
 * A DIRTY device is intentionally left showing "updates available"/diverged and is neither
 * auto-pulled (would clobber local edits) nor shown a surprise merge modal; the user
 * resolves it on their own time via the Save button. This is deliberately independent of the
 * auto-push toggle — that governs OUTGOING edits, whereas receiving a peer's saved state
 * live is the whole point of the cross-device feature. The pusher receives its own UPDATE
 * too, but by then baseline==cloud so it's a no-op.
 */
async function onRemoteRevision(): Promise<void> {
  const client = syncClient()
  const id = await liveUid()
  if (!client || !id || isBusy() || _merge.value) return
  await refreshStatus()
  // refreshStatus set _behind (cloud ahead of our baseline) and _dirty (unsynced local
  // edits). Live-pull only a clean, behind device — and only when Realtime sync is on; with
  // it off a peer push just badges "updates available" for a manual pull.
  if (realtimeOn() && _behind.value && !_dirty.value) await pullNow()
}

// ---- recovery --------------------------------------------------------------

/** Re-read the undo history from disk into the reactive list. */
async function refreshRecoveries(): Promise<void> {
  _recoveries.value = await listRecoverySnapshots()
}

/**
 * Undo something that replaced this device's data: restore the chosen snapshot (the newest by
 * default) over local state, then reload. The restored data diverges from whatever replaced
 * it, so the sync bookkeeping is reset — the next reconcile lets the user push it back up
 * ("use this device").
 *
 * Only the RESTORED snapshot is consumed; the rest of the history stays, so a wrong restore
 * is itself still undoable.
 */
async function restoreRecovery(id?: string): Promise<void> {
  const snap: RecoverySnapshot | null = id
    ? (_recoveries.value.find((s) => s.id === id) ?? null)
    : _recovery.value
  if (!snap) return
  setStatus('syncing')
  try {
    // Stash what we're about to replace, so restoring the WRONG snapshot isn't a dead end.
    const current = await exportBundle({ includeSecrets: true })
    if (bundleHasContent(current)) await saveRecoverySnapshot(current, 'revert')
    await importBundle(await openRecoveryBundle(snap))
    await clearRecoverySnapshot(snap.id)
    clearImportTornMarker()
    _importTorn.value = false
    setLocalState(0, null)
    if (import.meta.client) window.location.reload()
  } catch (e) {
    fail(e)
  }
}

/** Discard one snapshot by id, or the whole history when called with none. */
async function dismissRecovery(id?: string): Promise<void> {
  await clearRecoverySnapshot(id)
  await refreshRecoveries()
  if (!_recoveries.value.length) {
    clearImportTornMarker()
    _importTorn.value = false
  }
}

function onSignOut(): void {
  // Keeps local data AND the account-scoped baseline — see resetRuntimeState.
  clearReconcileSnooze()
  resetRuntimeState()
}

// ---- composable ------------------------------------------------------------

const _signedIn = computed(() => {
  const u = userRef()?.value
  return !!(u?.sub ?? u?.id)
})

const _syncState = computed(() => syncStateFor(_signedIn.value))

export function useSync() {
  // Manual-first: auto-sync defaults OFF (opt-in for power users in Settings). The Save
  // button drives pushes; auto-pull on sign-in still happens via reconcile().
  const autoSync = usePersistedBooleanState(AUTO_KEY, false)
  const syncSecrets = usePersistedBooleanState(SECRETS_KEY, false)
  // Realtime sync defaults ON: live cross-tab + cross-device propagation.
  const realtime = usePersistedBooleanState(REALTIME_SYNC_KEY, true)

  if (import.meta.client && !_initialized) {
    _initialized = true
    setSyncSession(useSupabaseClient() as never, useSupabaseUser() as never)
    setSyncPrefs(autoSync, realtime, syncSecrets)
    hydrateFromStorage()

    // Mirror the reactive realtime pref into the Nuxt-free flag that crossTab.ts and the
    // workspaces storage listener read (they run outside a setup context).
    watch(
      realtime,
      (v) => {
        setRealtimeSyncEnabled(v)
        // Turning realtime on with pending local edits should kick off an auto-push.
        if (v) void maybeAutoPush()
      },
      { immediate: true }
    )

    // Toggling "sync credentials" changes what a snapshot contains → push it.
    watch(syncSecrets, () => void maybeAutoPush())

    // Same-tab edit fan-out: refresh the change list immediately (both modes) and schedule a
    // debounced cloud push when realtime sync is on.
    onLocalStoreChange(() => {
      scheduleLocalStatusRefresh()
      scheduleRealtimePush()
    })

    // Surface the undo history (a previous boot's pull/merge/switch/import may have replaced
    // local content).
    void refreshRecoveries()

    // Did a restore start and never finish? importBundle is a clean-replace across three
    // IndexedDB databases and localStorage with no transaction spanning them, so a crash or a
    // quota error mid-way leaves the device half-replaced. Say so loudly and point at the
    // history, rather than silently serving torn state.
    if (wasImportTorn()) {
      _importTorn.value = true
      notify({
        level: 'warn',
        title: 'A restore was interrupted',
        description: 'This device may hold half-replaced data. You can restore a previous copy from Account → Security.'
      })
    }

    // Seed the Save button's state once on load (populates only if signed in).
    void refreshStatus()

    bindListeners()
  }

  return {
    // state
    status: _status,
    error: _error,
    merge: _merge,
    mergeOpen,
    establish: _establish,
    establishOpen,
    recovery: _recovery,
    recoveries: _recoveries,
    importTorn: _importTorn,
    localRevision: _localRevision,
    lastSyncedAt: _lastSyncedAt,
    signedIn: _signedIn,
    syncState: _syncState,
    behind: computed(() => _behind.value),
    changes: computed(() => _changes.value),
    changeCount,
    hasPendingChanges,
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
    // scenario 1 (establish) resolvers
    confirmEstablish,
    dismissEstablish,
    // merge sheet
    setMergeChoice,
    setItemChoice,
    applyMerge,
    cancelMerge,
    resolveUseThisDevice,
    resolveUseCloud,
    // recovery
    restoreRecovery,
    dismissRecovery,
    refreshRecoveries
  }
}
