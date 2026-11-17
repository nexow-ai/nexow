// On-device multi-account registry + switch orchestration.
//
// Lets a user keep several Nexow accounts on the same device and move between
// them smoothly (Instagram/Twitter "add account" style). Nexow holds ONE live
// Supabase session and ONE workspace, so switching is a coordinated, MODE-AWARE
// swap with no page reload:
//
//   cloud mode (default): flush the outbox → stop the doc feed → re-seal the
//   outgoing session → activate the target's session → tear down replication →
//   hydrate the target's docs from the cloud → rehydrate in-memory state
//   (rehydrateWorkspace.ts) → restart the doc feed. The cloud holds the
//   workspace, so nothing is banked on the device.
//
//   privacy mode ('local' storage_mode): the original bank/restore dance —
//   snapshot the outgoing account's local workspace into the registry, activate
//   the target's session, import its banked snapshot, rehydrate.
//
// The OUTGOING side is chosen by the device's current storageMode(); the
// INCOMING side by the target profile's storage_mode row, so cloud→local and
// local→cloud switches both land in the right driver.
//
// Sibling tabs adopt the swap in place over a BroadcastChannel (cloud targets);
// privacy-mode targets and any adoption failure fall back to a reload.
//
// Singleton (module-level refs) mirroring useAuth so the switcher UI, the
// account panel and the auth plugin all share one reactive source.

import { ref, computed, watch } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notify } from '~/utils/notify'
import { exportBundle, importBundle, emptyBundle } from '~/backup'
import { storageMode, setStorageMode, type StorageMode } from '~/sync/mode'
import { flushOutbox, freezeOutbox, unfreezeOutbox } from '~/sync/outbox'
import { flushLayoutPush, startLayoutSync } from '~/sync/layoutSync'
import {
  adoptWorkspacesBlob,
  hydrateDeferredCollections,
  hydrateFromCloud,
  startDocFeed,
  stopDocFeed,
  teardownCloudReplication
} from '~/sync/replicator'
import { liveUid } from '~/sync/session'
import { installLocalMirrorReplication } from '~/sync/localMirror'
import { setBootState } from '~/composables/account/useAppBoot'
import { signOutAndClean } from '~/accounts/logout'
import { DEVICE_KEY_STORAGE } from '~/devices/deviceIdentity'
import { rehydrateWorkspace } from '~/composables/account/rehydrateWorkspace'
import { cancelWorkspacesPersist, createDefaultState } from '~/composables/widgets/useDashboards'
import { sealSecret, openSecret, VaultLockedError } from '~/utils/security/deviceVault'
import type { SessionTokens } from '~/composables/account/useAuth'
import {
  listAccounts,
  putAccount,
  deleteAccount,
  getSealedSession,
  setSealedSession,
  getSnapshot,
  putSnapshot,
  getActiveUserId,
  setActiveUserId,
  type StoredAccount
} from '~/accounts/db'
import { fetchAccountCardStats } from '~/accounts/cardStats'
import { normalizePlanKey } from '~/billing/plans'
import { clearPosterCacheFor } from '~/widgets/posterCache'
import { clearBootSnapshotFor } from '~/sync/bootSnapshot'
import { privacyMoveInFlight, setAccountTransitionInFlight, holdAccountTransition } from '~/accounts/storageMoveGuard'

function widgetStorageMoveBlocksAccountChange(): boolean {
  if (!privacyMoveInFlight()) return false
  notify({ level: 'info', title: 'Widget data is moving', description: 'Wait for the storage move to finish before changing accounts.' })
  return true
}

/**
 * Restart the authoritative workspace_layouts reconcile + Realtime subscribe for the
 * account that just became live — the reload-free counterpart of the boot plugin's
 * startLayoutSync call.
 *
 * Every reload-free cloud switch tears layout sync down with the rest of replication
 * (teardownCloudReplication → stopLayoutSync) and then rebuilds the canvas from the
 * localStorage mirror that hydrateFromCloud regenerates — but that mirror is built
 * from the LEGACY `workspaces`/`screen` docs, not the authoritative row. Without this
 * restart, a widget added just before switching away "vanished" until a hard reload
 * (only the boot path refetched workspace_layouts), and queueLayoutPush stayed a
 * silent no-op (`_uid` null), so post-switch layout edits never reached the cloud and
 * were clobbered by the next boot's remote-wins fetch.
 */
async function restartLayoutSync(uid: string): Promise<void> {
  await startLayoutSync(uid, adoptWorkspacesBlob, createDefaultState)
}

/** A minimal view of the Supabase user (JWT claims) the registry needs. */
interface AuthClaims {
  sub?: string
  id?: string
  email?: string
}

/** The shape of a Supabase session as far as the registry cares (what an auth event
 *  hands us, and what we seal for a later silent switch). */
interface SessionLike {
  user?: { id?: string } | null
  access_token?: string
  refresh_token?: string
  expires_at?: number
}

/** Optional profile fields used to enrich a registry row for the switcher. */
interface ProfileMeta {
  id?: string
  username?: string | null
  display_name?: string | null
  avatar_url?: string | null
}

// sessionStorage keys (tab-scoped): the switch/add flow spans a page reload, so
// the intent + overlay must survive it, but must NOT leak across tab sessions.
const INTENT_KEY = 'nexow-accounts-intent'
const ADDING_KEY = 'nexow-accounts-adding'
/** Survives reload so post-boot code can show a switching toast. */
export const ACCOUNT_SWITCH_NOTICE_KEY = 'nexow-accounts-switching'
export const ACCOUNT_SWITCH_TOAST_ID = 'nexow-account-switch'

// `nexow-sync-*` bookkeeping is account-scoped and travels WITH each snapshot so a
// returning account fast-forwards instead of re-prompting a merge. The device id
// is per-DEVICE (not per-account), so it is preserved across swaps.
const SYNC_PREFIX = 'nexow-sync-'
const SYNC_DEVICE_KEY = DEVICE_KEY_STORAGE

/** What a pending reload should do to local storage before reconcile runs. */
type Intent = { type: 'switch'; target: string } | { type: 'fresh' }

const _accounts = ref<StoredAccount[]>([])
const _activeId = ref<string | null>(null)
const _busy = ref(false)
watch(_busy, setAccountTransitionInFlight, { flush: 'sync' })
let _loaded = false
let _client: SupabaseClient | null = null

// ---- session-storage helpers ----------------------------------------------

function readIntent(): Intent | null {
  if (!import.meta.client) return null
  try {
    const raw = sessionStorage.getItem(INTENT_KEY)
    return raw ? (JSON.parse(raw) as Intent) : null
  } catch {
    return null
  }
}
function setIntent(intent: Intent) {
  if (import.meta.client) sessionStorage.setItem(INTENT_KEY, JSON.stringify(intent))
}
function clearIntent() {
  if (import.meta.client) sessionStorage.removeItem(INTENT_KEY)
}

/** The user id that was active when an "add account" flow started ('' if the
 *  device was signed out). Stored in localStorage (not sessionStorage) so an
 *  email-confirmation link opened in another tab can still finish the add flow. */
function readAdding(): string | null {
  if (!import.meta.client) return null
  return localStorage.getItem(ADDING_KEY)
}
function setAdding(startUid: string) {
  if (import.meta.client) localStorage.setItem(ADDING_KEY, startUid)
}
function clearAdding() {
  if (import.meta.client) localStorage.removeItem(ADDING_KEY)
}

function markSwitchPending(label: string) {
  if (!import.meta.client) return
  sessionStorage.setItem(ACCOUNT_SWITCH_NOTICE_KEY, label)
}

function readSwitchPending(): string | null {
  if (!import.meta.client) return null
  return sessionStorage.getItem(ACCOUNT_SWITCH_NOTICE_KEY)
}

/** Dismiss the switching notice once profile/theme are ready (storage only). */
function clearSwitchNotice(): void {
  if (!import.meta.client) return
  sessionStorage.removeItem(ACCOUNT_SWITCH_NOTICE_KEY)
}

function showSwitchToast(label: string) {
  if (!import.meta.client) return
  const toast = useToast()
  const { t } = useNuxtApp().$i18n as { t: (key: string, args?: Record<string, string>) => string }
  toast.add({
    id: ACCOUNT_SWITCH_TOAST_ID,
    title: t('account.switcher.switchingTo', { account: label }),
    color: 'info',
    icon: 'i-lucide-circle-user',
    duration: 0,
    close: false
  })
}

/** True while a switch/add flow is in flight — sync auto-push should pause. */
export function isAccountSwitchInProgress(): boolean {
  return _busy.value
}

// ---- sync-key capture / restore -------------------------------------------

/** Snapshot the account-scoped `nexow-sync-*` localStorage keys (minus the
 *  per-device id) so a switch can hand the account back its own sync baseline. */
function captureSyncKeys(): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof localStorage === 'undefined') return out
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k || !k.startsWith(SYNC_PREFIX) || k === SYNC_DEVICE_KEY) continue
    const v = localStorage.getItem(k)
    if (v != null) out[k] = v
  }
  return out
}

/** Clear this device's account-scoped sync bookkeeping (keeps the device id). */
function clearSyncKeys() {
  if (typeof localStorage === 'undefined') return
  const toRemove: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k && k.startsWith(SYNC_PREFIX) && k !== SYNC_DEVICE_KEY) toRemove.push(k)
  }
  for (const k of toRemove) localStorage.removeItem(k)
}

/** Replace the account-scoped sync bookkeeping with a captured snapshot. Tolerates
 *  snapshots banked without one (`sync` is legacy bookkeeping being retired). */
function restoreSyncKeys(map: Record<string, string> | undefined) {
  clearSyncKeys()
  if (!map) return
  for (const [k, v] of Object.entries(map)) {
    if (k.startsWith(SYNC_PREFIX) && k !== SYNC_DEVICE_KEY && typeof v === 'string') {
      localStorage.setItem(k, v)
    }
  }
}

// ---- helpers ---------------------------------------------------------------

function claimsId(u: AuthClaims | null | undefined): string | null {
  return u?.sub ?? u?.id ?? null
}

function labelFor(a: Pick<StoredAccount, 'username' | 'displayName' | 'email'> | null | undefined): string {
  if (!a) return 'account'
  if (a.username) return `@${a.username}`
  return a.displayName || a.email || 'account'
}

function reloadNow() {
  if (import.meta.client) window.location.reload()
}

/** ~1 debounce window so any pending dashboard-layout write lands in storage
 *  before we snapshot the current account (the persist watcher is 200ms trailing). */
function settle(): Promise<void> {
  return new Promise((r) => setTimeout(r, 260))
}

async function sealSession(userId: string, tokens: SessionTokens): Promise<void> {
  try {
    await setSealedSession(userId, await sealSecret(JSON.stringify(tokens)))
  } catch (e) {
    // Expected while App Lock holds the vault — writers fail fast by design
    // (see deviceVault). The live Supabase session is fine; rehydrateAfterUnlock
    // re-seals via syncActiveSession once the PIN lands.
    if (e instanceof VaultLockedError) return
    console.warn('[nexow] could not persist session for account switching', e)
  }
}

async function openSession(userId: string): Promise<SessionTokens | null> {
  const sealed = await getSealedSession(userId)
  if (!sealed) return null
  try {
    return JSON.parse(await openSecret(sealed)) as SessionTokens
  } catch {
    return null
  }
}

/** The auth surface, or null when the client is absent OR incomplete. Guarding `.auth`
 *  and not just the client matters because most callers here are reached from
 *  fire-and-forget watchers: a TypeError inside one of those escapes as an unhandled
 *  rejection rather than surfacing at a call site anyone is awaiting. */
function authOf(): SupabaseClient['auth'] | null {
  return _client?.auth ?? null
}

/**
 * Bring back this account's sealed session, for a host that signs in without the dashboard's
 * account switcher. The session cookie expires after 8 hours, and the sealed refresh token is
 * what lets an installed widget opened the next day skip the sign-in screen. False when there
 * is nothing sealed or it no longer works, and the caller shows sign-in.
 */
async function restoreSealedSession(userId: string): Promise<boolean> {
  const tokens = await openSession(userId)
  if (!tokens) return false
  try {
    await activateSession(userId, tokens)
    return true
  } catch {
    return false
  }
}

async function currentTokens(): Promise<SessionTokens | null> {
  const auth = authOf()
  if (!auth) return null
  const { data } = await auth.getSession()
  const s = data.session
  if (!s?.access_token || !s?.refresh_token) return null
  return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at }
}

function currentUserId(): string | null {
  // Read from the reactive Supabase user without importing useAuth (avoids a cycle).
  const u = useSupabaseUser().value as AuthClaims | null
  return claimsId(u)
}

/** Which driver an ACCOUNT lives on, from its profile row. Returns null when the
 *  row is UNREADABLE — never guess 'cloud' for boot/switch decisions: treating a
 *  privacy-mode account as cloud on a transient profile error would run cloud
 *  hydration (or worse, migration) over its device-only data. Callers fail closed. */
async function readStorageMode(userId: string): Promise<StorageMode | null> {
  if (!_client) return null
  try {
    const { data, error } = await _client
      .from('profiles')
      .select('storage_mode')
      .eq('id', userId)
      .maybeSingle()
    if (error) return null
    return (data as { storage_mode?: string } | null)?.storage_mode === 'local' ? 'local' : 'cloud'
  } catch {
    return null
  }
}

/** Cloud-mode equivalent of the outgoing bank: no workspace snapshot (the cloud holds
 *  it), just fresh switcher metadata + a re-seal of the OUTGOING session's tokens so
 *  switching back stays silent. Best-effort — a failed metadata refresh must not
 *  block the switch (the tokens were re-sealed by every auth event anyway). */
async function refreshOutgoingRegistration(userId: string | null): Promise<void> {
  if (!userId) return
  try {
    const tokens = await currentTokens()
    if (tokens) await sealSession(userId, tokens)
    const row = _accounts.value.find((a) => a.userId === userId)
    if (row) await putAccount({ ...row, lastActiveAt: Date.now() })
  } catch (e) {
    console.warn('[nexow] could not refresh the outgoing account registration', e)
  }
}

async function refresh(): Promise<void> {
  if (!import.meta.client) return
  _accounts.value = await listAccounts()
  _activeId.value = await getActiveUserId()
}

async function ensureLoaded(): Promise<void> {
  if (_loaded || !import.meta.client) return
  _loaded = true
  await refresh()
}

// ---- registry writes -------------------------------------------------------

/** Upsert the currently signed-in user into the registry and mark it active.
 *  Called by the auth plugin after every successful sign-in (and profile load),
 *  so the active account always appears in the switcher with fresh metadata. */
async function registerActive(user: AuthClaims | null, profile?: ProfileMeta | null): Promise<void> {
  if (!import.meta.client) return
  const id = claimsId(user)
  if (!id) return
  const tokens = await currentTokens()
  if (tokens) await sealSession(id, tokens)
  const existing = _accounts.value.find((a) => a.userId === id)
  // Friends / plan are only readable for the live session — cache them here so
  // parked accounts still show a friends count and tier mark on the switcher.
  let stats = existing?.stats
  if (_client) {
    try {
      const createdAt = (useSupabaseUser().value as { created_at?: string } | null)?.created_at
      stats = await fetchAccountCardStats(_client, id, { owner: true, createdAt })
    } catch (e) {
      console.warn('[nexow] could not refresh account card stats', e)
    }
  }
  const credits = useCredits()
  if (!credits.loaded.value) await credits.load()
  const planKey = credits.loaded.value
    ? normalizePlanKey(credits.plan.value)
    : (existing?.planKey ?? 'free')
  await putAccount({
    userId: id,
    email: user?.email ?? null,
    username: profile?.username ?? null,
    displayName: profile?.display_name ?? null,
    avatarUrl: profile?.avatar_url ?? null,
    lastActiveAt: Date.now(),
    stats,
    planKey
  })
  await setActiveUserId(id)
  await refresh()
}

/**
 * Re-seal an account's session straight from an auth EVENT (SIGNED_IN / TOKEN_REFRESHED).
 *
 * Supabase refresh tokens are SINGLE-USE with reuse detection: every refresh rotates the
 * token, and presenting a consumed one revokes the whole session family — which is a full,
 * unavoidable re-login. So the sealed copy on disk must never lag the live one.
 *
 * We take the id and the tokens from the session the event carried, NOT from
 * `useSupabaseUser()` / `getSession()`. Those lag the event: on boot Supabase restores and
 * refreshes a session before the reactive user ref is populated, so a re-seal keyed off the
 * ref would read `null`, bail, and leave a STALE refresh token sealed. The next switch to
 * that account then replays a token the server already consumed → reuse detection → the
 * account is signed out and the user is asked to log in again. That was the bug.
 */
async function persistSession(session: SessionLike | null): Promise<void> {
  if (!import.meta.client) return
  const id = session?.user?.id
  if (!id || !session?.access_token || !session?.refresh_token) return
  await sealSession(id, {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at
  })
}

/** Re-seal the ACTIVE account's session by re-reading the client. Kept for callers that
 *  have no event session in hand; prefer persistSession(session) where one exists. */
async function syncActiveSession(): Promise<void> {
  if (!import.meta.client) return
  const id = currentUserId()
  if (!id) return
  const tokens = await currentTokens()
  if (tokens) await sealSession(id, tokens)
}

/** Persist the given account's live workspace (bundle + sync keys + session). */
async function snapshotCurrent(userId: string): Promise<void> {
  const bundle = await exportBundle({ includeSecrets: true })
  await putSnapshot(userId, { bundle, sync: captureSyncKeys() })
  const tokens = await currentTokens()
  if (tokens) await sealSession(userId, tokens)
}

// ---- flows -----------------------------------------------------------------

/**
 * Activate a stored account's session. Returns the LIVE session on success.
 *
 * Refresh tokens are single-use: if the stored access token had expired, setSession
 * CONSUMES this refresh token and rotates to a new one. We persist the resulting session
 * immediately, so the next switch uses the fresh token — replaying the consumed one trips
 * Supabase's reuse detection, which revokes the whole session family and forces a full
 * re-login. (The SIGNED_IN / TOKEN_REFRESHED handler seals it too; doing it here as well
 * means the sealed copy is correct even if the event is missed.)
 */
async function activateSession(userId: string, tokens: SessionTokens): Promise<void> {
  const auth = authOf()
  if (!auth) throw new Error('Session could not be restored')
  const { data, error } = await auth.setSession({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token
  })
  if (error) throw error
  const live = data.session
  if (!live?.access_token || !live?.refresh_token) throw new Error('Session could not be restored')
  // Seal against the id we're switching TO, not `live.user.id` — we already know it, and a
  // switch must never write one account's tokens under another's key.
  await sealSession(userId, {
    access_token: live.access_token,
    refresh_token: live.refresh_token,
    expires_at: live.expires_at
  })
}

/**
 * Silent switch to a stored account: settle + secure the outgoing side, re-activate the
 * target's session, swap the workspace by the target's storage mode, rehydrate live
 * state. No page reload.
 *
 * ORDER MATTERS. The session is activated BEFORE any local data is touched, so a failed
 * sign-in leaves the device exactly as it was. The previous order (swap first, authenticate
 * second) left a failed switch with the TARGET's widgets sitting under the OUTGOING
 * account's session — one account's data poised to be pushed into the other's cloud.
 */
async function switchTo(userId: string): Promise<void> {
  if (widgetStorageMoveBlocksAccountChange()) return
  await ensureLoaded()
  if (widgetStorageMoveBlocksAccountChange()) return
  if (_busy.value) return
  const active = currentUserId()
  if (userId === active) return

  const target = _accounts.value.find((a) => a.userId === userId) ?? null
  const tokens = await openSession(userId)
  if (widgetStorageMoveBlocksAccountChange()) return
  if (!tokens) {
    // No usable session sealed on this device — re-authenticate instead of a
    // silent switch, with the target's stored email prefilled so the user only
    // has to confirm credentials, not remember which address the account uses.
    notify({ level: 'info', title: labelFor(target), description: 'Please sign in again to switch to this account.' })
    useAuthModal().openAuth('email', target?.email ?? '')
    return
  }

  _busy.value = true
  const label = labelFor(target)
  markSwitchPending(label)
  showSwitchToast(label)

  /** Abandon the switch, telling the user why. */
  function abort(e: unknown, opts?: { reauth?: boolean }): void {
    clearSwitchNotice()
    useToast().remove(ACCOUNT_SWITCH_TOAST_ID)
    notify({
      level: 'error',
      title: 'Could not switch account',
      description: e instanceof Error ? e.message : String(e)
    })
    // Only an AUTH failure warrants the sign-in modal. A storage failure (a full quota while
    // banking the outgoing workspace) is not something the user can fix by logging in, and
    // throwing a login form at them just obscures the real problem.
    if (opts?.reauth) useAuthModal().openAuth('email', target?.email ?? '')
  }

  try {
    // The OUTGOING side runs by the device's CURRENT mode; the INCOMING side by the
    // target profile's storage_mode (read after authentication, below).
    const outgoingCloud = storageMode() === 'cloud'

    // 1. Let the trailing persist debounces land while the session is still the
    //    OUTGOING account's, so what we flush/bank below is complete.
    await settle()

    if (outgoingCloud) {
      // 2. Cloud mode banks nothing on the device — the cloud holds the workspace.
      //    Deliver the last edits instead; if they can't reach the cloud, the switch
      //    must not happen (they'd be dropped by the outbox's cross-account stamp
      //    the moment the session becomes the target's).
      if (!(await flushOutbox())) {
        abort(new Error('Your latest changes could not reach the cloud (offline?). Nothing was switched — try again once you are back online.'))
        return
      }
      // The layout rides its own workspace_layouts row, NOT the outbox — deliver
      // any pending push while the session is still the outgoing account's.
      // Without this, a widget add/removal in the last debounce window never
      // reached the cloud (post-swap the stale uid fails RLS): deleted widgets
      // resurrected on the next switch back — as empty describe-to-create boxes,
      // since their widget docs' tombstones DID flush just above.
      await flushLayoutPush()
      stopDocFeed()
      // Fresh switcher metadata + re-sealed tokens for the account we are leaving,
      // so switching back stays silent (same re-seal semantics as before).
      await refreshOutgoingRegistration(active)
    } else {
      // 2. Privacy/local mode: bank the outgoing workspace so it survives the swap.
      //    (Under the auth wall there is no signed-out work — a switch always leaves
      //    a signed-in account.) If banking fails we STOP: a switch we can't undo is
      //    worse than a switch that didn't happen. Nothing has been touched yet.
      try {
        if (active) await snapshotCurrent(active)
      } catch (e) {
        abort(e)
        return
      }
    }

    // 3. Authenticate. Still nothing local touched, so a rejected session is a clean
    //    no-op — except the doc feed we just stopped, which is restarted on failure.
    try {
      if (widgetStorageMoveBlocksAccountChange()) {
        if (outgoingCloud && active) startDocFeed(active)
        clearSwitchNotice()
        useToast().remove(ACCOUNT_SWITCH_TOAST_ID)
        return
      }
      await activateSession(userId, tokens)
    } catch (e) {
      if (outgoingCloud && active) startDocFeed(active)
      abort(e, { reauth: true })
      return
    }

    // Past this line the session is the TARGET's. Kill any persist debounce that
    // survived the settle, and FREEZE the outbox until the swap completes — a late
    // debounce from another store (widget state 300ms, thumbnails, appearance)
    // would carry the OUTGOING account's data but be stamped with the TARGET's uid,
    // sailing past the cross-account flush guard into the wrong account's rows.
    cancelWorkspacesPersist()
    freezeOutbox()
    try {
      // 4. Drop the outgoing account's replication state (its queued writes were
      //    flushed above; the cache and feed belong to the account we just left).
      if (outgoingCloud) teardownCloudReplication()

      // 5. Swap the workspace by the TARGET's storage mode. An UNREADABLE mode
      //    fails closed (never guess 'cloud' — the target may be a privacy-mode
      //    account whose banked snapshot must not be bypassed): the session is
      //    already the target's, so surface the boot error screen, whose retry
      //    re-reads the profile and re-runs the boot.
      const targetMode = await readStorageMode(userId)
      if (!targetMode) {
        setBootState('error', 'Could not read this account\'s storage settings. Retry once you are back online.')
        notify({
          level: 'error',
          title: 'Could not load this account\'s data',
          description: 'The account was switched, but its storage settings could not be read. Retry from the error screen.'
        })
        await setActiveUserId(userId)
        await refresh()
        return
      }
      if (targetMode === 'cloud') {
        setStorageMode('cloud')
        installLocalMirrorReplication() // idempotent; needed when the device booted in privacy mode
        let hydrated = false
        try {
          await hydrateFromCloud()
          hydrated = true
        } catch (e) {
          // The switch itself is done (session + mode are the target's) but its data
          // never arrived. Surface the boot error screen with its retry — finishing
          // half-blind beats stranding the target session over the outgoing data.
          setBootState('error', e instanceof Error ? e.message : String(e))
          notify({
            level: 'error',
            title: 'Could not load this account\'s data',
            description: 'The account was switched, but its workspace could not be downloaded. Retry from the error screen.'
          })
        }
        if (hydrated) {
          // Layout FIRST: refetch the authoritative workspace_layouts row (and
          // re-arm pushes — teardownCloudReplication stopped layout sync above)
          // BEFORE rehydrateWorkspace repaints. The fetch refreshes the local
          // warm cache, so the remount below paints the final layout ONCE instead
          // of flashing the stale legacy mirror and jumping when the row lands.
          await restartLayoutSync(userId)
          await rehydrateWorkspace()
          startDocFeed(userId)
        }
        await setActiveUserId(userId)
        await refresh()
        if (hydrated) {
          setBootState('ready')
          // The deferred half of the hydration (previews, usage, notices, assistant
          // transcripts) streams in behind the swapped-in workspace.
          void hydrateDeferredCollections()
        }
      } else {
        // Privacy-mode target: the banked snapshot IS the account's workspace.
        //
        // A failure here would leave the target signed in over the outgoing account's
        // data. There is no way to un-ring that bell in place, so hand the job to the
        // boot path instead: stamp the switch intent and reload —
        // plugins/00.accounts-restore.client.ts applies the target's snapshot early.
        setStorageMode('local')
        try {
          const snap = await getSnapshot(userId)
          if (snap) {
            await importBundle(snap.bundle)
            restoreSyncKeys(snap.sync)
          } else {
            // First switch to an account with a session but no snapshot yet — start clean.
            await importBundle(emptyBundle())
            clearSyncKeys()
          }
          await rehydrateWorkspace()
        } catch (e) {
          console.warn('[nexow] workspace swap failed mid-switch — reloading into the target', e)
          await setActiveUserId(userId)
          setIntent({ type: 'switch', target: userId })
          reloadNow()
          return
        }
        await setActiveUserId(userId)
        await refresh()
        setBootState('ready')
      }
    } finally {
      unfreezeOutbox()
    }
  } finally {
    _busy.value = false
  }

  // 6. Sibling tabs are still showing the OUTGOING account's workspace over the
  //    INCOMING account's session — tell them to adopt the swap before an edit there
  //    corrupts either (see bindSwapListener).
  announceSwap(userId)
}

/** Start adding another account: preserve the current one (so it stays
 *  switchable) and open the sign-in modal. The new sign-in is picked up by the
 *  auth plugin (finishAdd), which resets the device to a clean workspace for the
 *  new account before reconcile pulls its cloud data. */
async function beginAddAccount(): Promise<void> {
  if (widgetStorageMoveBlocksAccountChange()) return
  const releaseTransition = holdAccountTransition()
  try {
    await ensureLoaded()
    if (widgetStorageMoveBlocksAccountChange()) return
    const active = currentUserId()
    if (active) {
      await settle()
      if (storageMode() === 'cloud') {
        // The cloud holds this account's workspace — deliver the last edits instead
        // of banking a device snapshot that could later shadow the real data. A
        // failed flush ABORTS (mirroring switchTo): finishAdd's teardown would drop
        // the queued writes for good, even after connectivity returns.
        if (!(await flushOutbox())) {
          notify({
            level: 'error',
            title: 'Could not add an account',
            description: 'Your latest changes could not reach the cloud (offline?). Nothing was changed — try again once you are back online.'
          })
          return
        }
        // Same as switchTo: the layout's own row is outside the outbox.
        await flushLayoutPush()
      } else {
        await snapshotCurrent(active)
      }
      // Keep the departing account in the switcher with fresh metadata (snapshot
      // alone only saves workspace + session tokens).
      const auth = useAuth()
      await registerActive(useSupabaseUser().value as AuthClaims, auth.profile.value)
    }
    if (widgetStorageMoveBlocksAccountChange()) return
    setAdding(active ?? '')
    useAuthModal().openAuth('email')
  } finally { releaseTransition() }
}

/** Called by the auth plugin when a sign-in completes DURING an add-account flow.
 *  Records the new account, then boots it: in place (teardown → hydrate → rehydrate →
 *  feed) when both the device and the new account are cloud-mode; via the classic
 *  clean-workspace reload for privacy-mode flows or when the in-place boot fails. */
async function finishAdd(user: AuthClaims | null): Promise<void> {
  clearAdding()
  const id = claimsId(user)
  if (!id) return
  const tokens = await currentTokens()
  if (tokens) await sealSession(id, tokens)
  const existing = _accounts.value.find((a) => a.userId === id)
  const credits = useCredits()
  if (!credits.loaded.value) await credits.load()
  await putAccount({
    userId: id,
    email: user?.email ?? null,
    username: existing?.username ?? null,
    displayName: existing?.displayName ?? null,
    avatarUrl: existing?.avatarUrl ?? null,
    lastActiveAt: Date.now(),
    stats: existing?.stats,
    planKey: credits.loaded.value
      ? normalizePlanKey(credits.plan.value)
      : (existing?.planKey ?? 'free')
  })
  await setActiveUserId(id)
  const label = labelFor(user ? { username: null, displayName: null, email: user.email ?? null } : null)
  markSwitchPending(label)

  // In-place boot only when the OUTGOING device is already in cloud mode (its IDB is
  // empty and the mirror patch is live) AND the NEW account is cloud-mode too. Every
  // other pairing keeps the old pristine-reload path: restorePending empties the
  // device before the boot plugin resolves the new account's mode (and runs the
  // legacy migration, which must only ever see a CLEAN device).
  if (storageMode() === 'cloud' && (await readStorageMode(id)) === 'cloud') {
    _busy.value = true
    showSwitchToast(label)
    try {
      // Kill anything the outgoing workspace still has in flight — the session is
      // already the NEW account's, so a late debounce/queued write must not land.
      // Freeze the outbox for the whole in-place boot for the same reason (the
      // switchTo barrier).
      cancelWorkspacesPersist()
      freezeOutbox()
      try {
        teardownCloudReplication()
        await hydrateFromCloud() // clean-replaces the localStorage mirrors too
        // Layout BEFORE the repaint: refresh the warm cache from the authoritative
        // workspace_layouts row (and re-arm pushes) so rehydrateWorkspace paints
        // the final layout once — see restartLayoutSync.
        await restartLayoutSync(id)
        await rehydrateWorkspace()
      } finally {
        unfreezeOutbox()
      }
      startDocFeed(id)
      setBootState('ready')
      void hydrateDeferredCollections()
      return
    } catch (e) {
      console.warn('[nexow] in-place add-account boot failed — reloading fresh', e)
      // fall through to the reload path
    } finally {
      _busy.value = false
    }
  }
  setIntent({ type: 'fresh' })
  reloadNow()
}

/** Remove an account from THIS device only (local snapshot + session + row). The
 *  cloud copy is untouched — signing in again re-links it. Removing the active
 *  account switches to another stored account, or signs out if none remain. */
async function removeAccount(userId: string): Promise<void> {
  if (widgetStorageMoveBlocksAccountChange()) return
  await ensureLoaded()
  if (widgetStorageMoveBlocksAccountChange()) return
  const isActive = userId === currentUserId()
  await deleteAccount(userId)
  // The boot posters are the one durable on-device copy of a cloud account's content
  // (the doc cache is memory-only), and this flow never reaches wipeLocalData — so
  // without this, "remove from this device" would leave rendered pictures of the
  // removed account's dashboards behind.
  await clearPosterCacheFor(userId)
  await clearBootSnapshotFor(userId)
  await refresh()

  if (!isActive) return

  const next = _accounts.value[0] ?? null
  if (next) {
    await switchTo(next.userId)
    // switchTo banks the OUTGOING account on its way out — which here is the account we
    // just removed, so it would resurrect the very snapshot/session/row we deleted and
    // leave this device holding a workspace the user asked us to forget. Delete it again,
    // now that we're no longer standing in it.
    await deleteAccount(userId)
    await refresh()
  } else {
    // No accounts left: the full logout — flush/teardown replication, sign out,
    // wipe the device, reload onto the auth wall.
    clearSwitchNotice()
    await setActiveUserId(null)
    await signOutAndClean()
  }
}

/** True while an add-account sign-in is pending (drives the auth plugin). */
function isAdding(): boolean {
  return readAdding() != null
}

/** Abort an in-progress add-account flow when the auth modal is dismissed
 *  without signing into a different account. */
function cancelAddIfAborted(): void {
  if (!isAdding()) return
  const startId = readAdding() ?? ''
  const current = claimsId(useSupabaseUser().value as AuthClaims | null) ?? ''
  if (current === startId) clearAdding()
}

/** Post-sign-in hook for the auth plugin. Registers the active account, or
 *  finishes an add-account flow when the new user differs from the account that
 *  was active when add started. Returns true when finishAdd handled the boot
 *  itself (in place, or via a reload) — the caller must then skip its own boot. */
async function onSignedIn(user: AuthClaims | null, profile?: ProfileMeta | null): Promise<boolean> {
  if (!user) return false
  if (isAdding()) {
    const startId = readAdding() ?? ''
    const newId = claimsId(user) ?? ''
    if (newId && newId !== startId) {
      await finishAdd(user)
      return true
    }
    clearAdding()
  }
  await registerActive(user, profile)
  return false
}

/** Refresh the active account's switcher row when profile metadata changes
 *  (e.g. after claiming a @username post-sign-up). */
async function refreshActiveProfile(user: AuthClaims | null, profile?: ProfileMeta | null): Promise<void> {
  if (!import.meta.client || !user || !profile) return
  const id = claimsId(user)
  if (!id || id !== currentUserId()) return
  if (profile.id && profile.id !== id) return
  await registerActive(user, profile)
}

/**
 * Apply a pending switch/add intent EARLY in boot, before the auth plugin runs
 * cloud reconcile. Restores the target account's workspace snapshot (switch) or
 * resets to an empty workspace (fresh add) so reconcile compares the right data.
 */
async function restorePending(): Promise<void> {
  if (!import.meta.client) return
  const intent = readIntent()
  if (!intent) return
  clearIntent()
  try {
    if (intent.type === 'switch') {
      const snap = await getSnapshot(intent.target)
      if (snap) {
        await importBundle(snap.bundle)
        restoreSyncKeys(snap.sync)
      } else {
        // First switch to an account that has a session but no snapshot yet
        // (e.g. freshly added) — start clean and let reconcile pull from cloud.
        await importBundle(emptyBundle())
        clearSyncKeys()
      }
    } else {
      await importBundle(emptyBundle())
      clearSyncKeys()
    }
  } catch (e) {
    console.warn('[nexow] account workspace restore failed', e)
  }
}

/** Boot entry point (see plugins/00.accounts-restore.client.ts). Standalone so it
 *  runs BEFORE the Supabase auth plugin without needing the client to be ready. */
export async function restoreAccountsOnBoot(): Promise<void> {
  await restorePending()
  bindSwapListener()
}

// ---- cross-tab coherence ---------------------------------------------------

// A switch swaps this device's stores in place, but OTHER tabs keep serving the previous
// account: their in-memory widget/layout singletons are the old account's, while the
// session (shared across tabs) is now the NEW account's — and the next edit there writes
// one account's widgets into the other's stores, then pushes them to the wrong cloud.
// That is silent data corruption, and no amount of reactive re-reading fixes it: the
// tab's whole object graph is stale.
//
// So the switching tab tells its siblings to adopt the swap IN PLACE: tear down their
// replication state, hydrate the new account from the cloud, rehydrate their singletons,
// re-bind their feed. Privacy-mode targets and any failure fall back to the old, safe
// behavior — a reload. A BroadcastChannel never delivers to the sender, which is exactly
// what we want (and load-bearing): the switching tab already swapped in place and must
// NOT run this handler for its own swap.
const SWAP_CHANNEL = 'nexow-account-swap'
let _swapBus: BroadcastChannel | null = null
let _swapBound = false

function swapBus(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (!_swapBus) _swapBus = new BroadcastChannel(SWAP_CHANNEL)
  return _swapBus
}

/** Tell the other tabs on this device that the active account changed under them. */
function announceSwap(userId: string): void {
  swapBus()?.postMessage({ userId })
}

/** Adopt a swap a SIBLING tab performed, without reloading this tab. */
async function adoptSiblingSwap(announcedUserId: string | null): Promise<void> {
  _busy.value = true
  freezeOutbox() // this tab's late debounces are the outgoing account's — never stamp them with the new uid
  try {
    // Whatever this tab was replicating belongs to the account the device just left;
    // its un-flushed writes are undeliverable anyway (the outbox drops writes whose
    // uid stamp differs from the live session).
    cancelWorkspacesPersist()
    stopDocFeed()
    teardownCloudReplication()

    // The session storage is shared, so this tab's client can resolve the NEW uid —
    // and it must agree with the announcement before we hydrate anything under it.
    const live = await liveUid()
    if (!live || (announcedUserId && live !== announcedUserId)) {
      reloadNow()
      return
    }
    if (await readStorageMode(live) !== 'cloud') {
      // Privacy-mode target (or an unreadable profile — fail closed): this tab must
      // re-read the swapped stores from scratch through the boot path.
      reloadNow()
      return
    }

    setStorageMode('cloud')
    installLocalMirrorReplication()
    await hydrateFromCloud()
    // Layout BEFORE the repaint: refresh the warm cache from the authoritative
    // workspace_layouts row (and re-arm pushes — the swap tore layout sync down
    // with the rest of replication) so rehydrateWorkspace paints the final
    // layout once — see restartLayoutSync.
    await restartLayoutSync(live)
    await rehydrateWorkspace()
    startDocFeed(live)
    setBootState('ready')
    void hydrateDeferredCollections()
  } catch (e) {
    console.warn('[nexow] sibling swap adoption failed — reloading', e)
    reloadNow()
  } finally {
    unfreezeOutbox()
    _busy.value = false
  }
}

/** Adopt the swap in place when a SIBLING tab switches accounts. */
function bindSwapListener(): void {
  if (_swapBound || !import.meta.client) return
  const bus = swapBus()
  if (!bus) return
  _swapBound = true
  bus.onmessage = (event: MessageEvent) => {
    // Don't fight a switch this tab is itself performing (a sibling switching at the same
    // moment); the in-flight one wins and this tab settles on the next boot anyway.
    if (_busy.value) return
    const userId = (event.data as { userId?: unknown } | null)?.userId
    void adoptSiblingSwap(typeof userId === 'string' ? userId : null)
  }
}

/** Whether a reload was triggered by an account switch/add (toast pending). */
export function hasPendingSwitchNotice(): boolean {
  return !!readSwitchPending()
}

export function useAccounts() {
  if (import.meta.client && !_client) {
    _client = useSupabaseClient() as unknown as SupabaseClient
  }
  void ensureLoaded()
  return {
    accounts: _accounts,
    activeId: _activeId,
    hasOtherAccounts: computed(() => _accounts.value.some((a) => a.userId !== _activeId.value)),
    // lifecycle (auth plugin + boot plugin)
    registerActive,
    persistSession,
    restoreSealedSession,
    syncActiveSession,
    finishAdd,
    onSignedIn,
    refreshActiveProfile,
    isAdding,
    cancelAddIfAborted,
    restorePending,
    ensureLoaded,
    clearSwitchNotice,
    hasPendingSwitchNotice,
    busy: _busy,
    // user actions
    switchTo,
    beginAddAccount,
    removeAccount,
    refresh,
    labelFor
  }
}
