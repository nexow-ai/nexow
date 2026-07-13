// On-device multi-account registry + switch orchestration.
//
// Lets a user keep several Nexow accounts on the same device and move between
// them smoothly (Instagram/Twitter "add account" style). Nexow holds ONE live
// Supabase session and ONE local workspace, so switching is a coordinated swap:
//
//   1. snapshot the current account's local workspace (backup bundle + the
//      account-scoped `nexow-sync-*` bookkeeping) into the registry
//   2. re-activate the target account's session via client.auth.setSession()
//   3. restore the target's workspace snapshot and rehydrate in-memory state
//      (no full page reload — see rehydrateWorkspace.ts)
//
// Add-account / sign-out flows that need a pristine boot still use reload; only
// switchTo swaps live in the tab.
//
// Singleton (module-level refs) mirroring useAuth/useSync so the switcher UI, the
// account panel and the auth plugin all share one reactive source.

import { ref, computed } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { notify } from '~/utils/notify'
import { exportBundle, importBundle, emptyBundle } from '~/backup'
import { saveRecoverySnapshot } from '~/backup/recovery'
import { bundleHasContent } from '~/sync'
import { rehydrateWorkspace } from '~/composables/account/rehydrateWorkspace'
import { sealSecret, openSecret } from '~/utils/security/deviceVault'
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
const SYNC_DEVICE_KEY = 'nexow-sync-device'

/** What a pending reload should do to local storage before reconcile runs. */
type Intent = { type: 'switch'; target: string } | { type: 'fresh' }

const _accounts = ref<StoredAccount[]>([])
const _activeId = ref<string | null>(null)
const _busy = ref(false)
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

/** Replace the account-scoped sync bookkeeping with a captured snapshot. */
function restoreSyncKeys(map: Record<string, string>) {
  clearSyncKeys()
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

async function currentTokens(): Promise<SessionTokens | null> {
  if (!_client) return null
  const { data } = await _client.auth.getSession()
  const s = data.session
  if (!s?.access_token || !s?.refresh_token) return null
  return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at }
}

function currentUserId(): string | null {
  // Read from the reactive Supabase user without importing useAuth (avoids a cycle).
  const u = useSupabaseUser().value as AuthClaims | null
  return claimsId(u)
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
  await putAccount({
    userId: id,
    email: user?.email ?? null,
    username: profile?.username ?? null,
    displayName: profile?.display_name ?? null,
    avatarUrl: profile?.avatar_url ?? null,
    lastActiveAt: Date.now()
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

/**
 * Stash work made while SIGNED OUT before a flow replaces it wholesale.
 *
 * Every switch/add banks the outgoing account's workspace under its user id — but work done
 * signed out belongs to no account, so there is nowhere to bank it and it was simply
 * destroyed: switch into a stored account (the switcher is reachable signed-out, whenever
 * the device has accounts on it) and an anonymous session's widgets were gone, with no undo.
 *
 * Stash it as the recovery snapshot — the same one-click undo a cloud pull uses, surfaced in
 * Account → Security. Best-effort: a failed stash must never block the switch, but it must
 * never be silent either.
 */
async function bankSignedOutWork(): Promise<void> {
  const bundle = await exportBundle({ includeSecrets: true })
  if (!bundleHasContent(bundle)) return // nothing worth keeping — an empty device stashes nothing
  const saved = await saveRecoverySnapshot(bundle, 'switch')
  if (!saved) {
    // The stash FAILED and the swap that follows would replace this work with no way back.
    // Throw: the caller aborts the switch. Refusing to switch is a recoverable annoyance;
    // destroying an unsaved session is not.
    throw new Error('Could not save a copy of your signed-out work, so the account was not switched. Free up some storage and try again.')
  }
  // Say so. Stashing it silently is only half the promise — the user watched their workspace
  // get replaced and has no reason to guess it's recoverable.
  notify({
    level: 'info',
    title: 'Your signed-out work was saved',
    description: 'Restore it any time from Account → Security.'
  })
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
  const { data, error } = await _client!.auth.setSession({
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
 * Silent switch to a stored account: snapshot the outgoing one, re-activate the target's
 * session, swap the workspace, rehydrate live state. No page reload.
 *
 * ORDER MATTERS. The session is activated BEFORE any local data is touched, so a failed
 * sign-in leaves the device exactly as it was. The previous order (swap first, authenticate
 * second) left a failed switch with the TARGET's widgets sitting under the OUTGOING
 * account's session — and the next reconcile, seeing no baseline for that pairing, would
 * offer to merge one account's widgets into the other's cloud.
 */
async function switchTo(userId: string): Promise<void> {
  await ensureLoaded()
  if (_busy.value) return
  const active = currentUserId()
  if (userId === active) return

  const target = _accounts.value.find((a) => a.userId === userId) ?? null
  const tokens = await openSession(userId)
  if (!tokens) {
    // No usable session sealed on this device — re-authenticate instead of a silent switch.
    notify({ level: 'info', title: labelFor(target), description: 'Please sign in again to switch to this account.' })
    useAuthModal().openAuth('email')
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
    if (opts?.reauth) useAuthModal().openAuth('email')
  }

  try {
    // 1. Bank the outgoing workspace so it survives the swap. A signed-in account gets a
    //    full snapshot (bundle + baseline + tokens) keyed by its user id; signed-out work has
    //    no id to file under, so it becomes the restorable recovery snapshot instead. If
    //    either fails we STOP: a switch we can't undo is worse than a switch that didn't
    //    happen. Nothing has been touched at this point.
    try {
      await settle()
      if (active) await snapshotCurrent(active)
      else await bankSignedOutWork()
    } catch (e) {
      abort(e)
      return
    }

    // 2. Authenticate. Still nothing local touched, so a rejected session is a clean no-op.
    try {
      await activateSession(userId, tokens)
    } catch (e) {
      abort(e, { reauth: true })
      return
    }

    // 3. Swap the workspace. Reconcile can't race this: the auth watcher's onSignIn is
    //    suppressed while _busy is true, and we run one explicitly at the end.
    //
    //    Past this line the session is ALREADY the target's, so a failure here would leave
    //    the target signed in over the outgoing account's data — the exact corrupt pairing
    //    step 2's ordering exists to prevent. There is no way to un-ring that bell in place,
    //    so we hand the job to the boot path instead: stamp the switch intent and reload.
    //    plugins/00.accounts-restore.client.ts applies the target's snapshot BEFORE the auth
    //    plugin reconciles, which lands us in a coherent state either way.
    try {
      const snap = await getSnapshot(userId)
      if (snap) {
        await importBundle(snap.bundle)
        restoreSyncKeys(snap.sync)
      } else {
        // First switch to an account with a session but no snapshot yet (freshly added) —
        // start clean and let the reconcile below pull its data from the cloud.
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
  } finally {
    _busy.value = false
  }

  // 4. Sibling tabs are still showing the OUTGOING account's workspace over the INCOMING
  //    account's session — tell them to boot fresh before an edit there corrupts either.
  announceSwap(userId)

  // 5. One deterministic reconcile, now that the session AND the workspace are both the
  //    target's. The auth watcher's own onSignIn was suppressed by _busy above (that guard
  //    is what stops it reconciling the wrong pairing mid-swap), so without this the
  //    incoming account would not pull its cloud updates until the next boot or tab focus.
  void useSync().syncNow()
}

/** Start adding another account: preserve the current one (so it stays
 *  switchable) and open the sign-in modal. The new sign-in is picked up by the
 *  auth plugin (finishAdd), which resets the device to a clean workspace for the
 *  new account before reconcile pulls its cloud data. */
async function beginAddAccount(): Promise<void> {
  await ensureLoaded()
  const active = currentUserId()
  if (active) {
    await settle()
    await snapshotCurrent(active)
    // Keep the departing account in the switcher with fresh metadata (snapshot
    // alone only saves workspace + session tokens).
    const auth = useAuth()
    await registerActive(useSupabaseUser().value as AuthClaims, auth.profile.value)
  }
  setAdding(active ?? '')
  useAuthModal().openAuth('email')
}

/** Called by the auth plugin when a sign-in completes DURING an add-account flow.
 *  Records the new account and reloads into a clean workspace (the boot plugin
 *  applies the empty bundle before reconcile, so the new account then pulls its
 *  own cloud data instead of inheriting the previous account's local state). */
async function finishAdd(user: AuthClaims | null): Promise<void> {
  const startedFrom = readAdding() // '' when the add began on a signed-OUT device
  clearAdding()
  const id = claimsId(user)
  if (!id) return
  // The reload below boots into an EMPTY workspace (intent 'fresh'). If the add began while
  // signed out, the work on screen belongs to no account and beginAddAccount had nothing to
  // snapshot it under — so stash it now, at the point of no return, or it is destroyed.
  if (!startedFrom) await bankSignedOutWork()
  const tokens = await currentTokens()
  if (tokens) await sealSession(id, tokens)
  await putAccount({
    userId: id,
    email: user?.email ?? null,
    username: null,
    displayName: null,
    avatarUrl: null,
    lastActiveAt: Date.now()
  })
  await setActiveUserId(id)
  markSwitchPending(labelFor(user ? { username: null, displayName: null, email: user.email ?? null } : null))
  setIntent({ type: 'fresh' })
  reloadNow()
}

/** Remove an account from THIS device only (local snapshot + session + row). The
 *  cloud copy is untouched — signing in again re-links it. Removing the active
 *  account switches to another stored account, or signs out if none remain. */
async function removeAccount(userId: string): Promise<void> {
  await ensureLoaded()
  const isActive = userId === currentUserId()
  await deleteAccount(userId)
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
    // No accounts left: fully sign out and reset to a clean device.
    clearSwitchNotice()
    await setActiveUserId(null)
    try {
      await _client?.auth.signOut()
    } catch { /* best-effort */ }
    setIntent({ type: 'fresh' })
    reloadNow()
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
 *  finishes an add-account flow (reload into a clean workspace) when the new
 *  user differs from the account that was active when add started.
 *  Returns true when a reload was triggered (caller should skip reconcile). */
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
// account: their in-memory widget/layout singletons are the old account's, while IndexedDB
// and localStorage now hold the new one's. The Supabase session is shared across tabs, so a
// stale tab is now authenticated as the NEW account while displaying the OLD one's work —
// and the next edit there writes one account's widgets into the other's stores, then pushes
// them to the wrong cloud. That is silent data corruption, and no amount of reactive
// re-reading fixes it: the tab's whole object graph is stale.
//
// So the switching tab tells its siblings to boot fresh. A BroadcastChannel never delivers
// to the sender, which is exactly what we want — the switching tab already rehydrated in
// place and must NOT reload itself (that would strand it mid-swap).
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

/** Reload this tab when a SIBLING tab switches accounts. */
function bindSwapListener(): void {
  if (_swapBound || !import.meta.client) return
  const bus = swapBus()
  if (!bus) return
  _swapBound = true
  bus.onmessage = () => {
    // Don't fight a switch this tab is itself performing (a sibling switching at the same
    // moment); the in-flight one wins and this tab settles on the next boot anyway.
    if (_busy.value) return
    reloadNow()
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
