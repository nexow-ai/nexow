// Reactive state + cross-tab plumbing for App Lock (the 4-digit PIN glass).
// Crypto and policy live in utils/security/appLock + deviceVault; this module
// owns the per-tab status machine the overlay and the settings section render,
// and keeps sibling tabs in step over a BroadcastChannel:
//
//   'hello'    a locked tab asking whether a sibling is already unlocked
//   'unlocked' the unwrapped active key (CryptoKey structured-clones) — one
//              PIN entry unlocks the whole browser session, and an enable/
//              change-PIN in one tab keeps the others usable
//   'locked'   drop keys everywhere at once
//   'config'   the registry rotated (enable/disable/change/wipe) — re-read it
//
// Status is 'unknown' only between the synchronous localStorage hint and the
// first keyring read; the hint lets the glass cover a locked boot's very first
// paint instead of flashing the workspace.
//
// The status also drives the BOOT GATE (utils/security/appLockGate): while it
// reads 'locked' the app behind the glass does not hydrate or mount, so the
// keypad has the main thread to itself. Every transition therefore goes through
// setStatus() rather than assigning the ref.

import { computed, ref, watch } from 'vue'
import {
  adoptUnlockedKey,
  armVaultGateIfLocked,
  grabUnlockedActiveKey,
  invalidateVaultCaches,
  lockVault
} from '~/utils/security/deviceVault'
import {
  appLockState,
  applyUnlockSkip,
  attemptUnlock,
  changeAppLockPin,
  clearUnlockSkip,
  disableAppLock,
  enableAppLock,
  readAppLockHint,
  setAppLockHint,
  setAutoLockMs,
  setSkipLockMs,
  wipeAppLock,
  type UnlockAttempt
} from '~/utils/security/appLock'
import { __resetAppLockGateForTests, setAppLockedForBoot } from '~/utils/security/appLockGate'
import { resetVaultSecretsCache } from '~/sync/vaultCache'
import { hubLock, hubUnlock } from '~/connections/dataHub'
import { abortAllRuns } from '~/copilot/copilotSessions'
import { abortAllAgentRuns } from '~/widgets/apps/runControllers'

/**
 * Blank the places decrypted secrets outlive their cache, and stop everything still
 * acting on the user's behalf: useApiKey holds the BYOK key in a module ref,
 * useConnections holds credential maps in its store, the data hub holds open venue
 * streams, and the two agentic loops (Copilot turns, agent Test runs) keep streaming
 * to the model provider and calling tools. Emptying the vault caches touches none of
 * them — all were filled or started while unlocked and none re-check until asked.
 * Locking without this leaves the keys one `useApiKey().apiKey` away, venue sockets
 * streaming, and tool calls landing, in a tab that is supposedly sealed.
 *
 * Synchronous on purpose. An earlier version awaited `useConnections()
 * .reloadFromStorage()` and cleared nothing in either mode: privacy-mode listings
 * park on the unlock gate (so the old plaintext just sat there), and cloud-mode
 * listings take doLoad's `degraded` branch, which carries the previous credentials
 * back over by design. stripCredentialsForLock() rewrites the store directly.
 */
function dropPlaintextConsumers(): void {
  // These three first: they're what stops NETWORK traffic and outbound actions, and
  // the only ones with no Nuxt dependency. The composables below can throw when this
  // runs outside a Nuxt context (the BroadcastChannel handler), and a lock that left
  // its venue sockets or a tool loop running is the worst failure to inherit.
  hubLock()
  // Abort, not pause — see abortAllRuns/abortAllAgentRuns. Both keep the partial
  // turn, so this costs a truncation, not the user's work, and neither resumes on
  // unlock. Nothing to mirror in rehydrateAfterUnlock.
  abortAllRuns()
  abortAllAgentRuns()
  // A live voice session (an open mic driving the app) and any app action it was
  // carrying out end with the lock: a sealed tab must not keep listening or acting.
  for (const fn of _onLock) {
    try {
      fn()
    } catch (err) {
      console.warn('[nexow] a lock hook failed', err)
    }
  }
  try {
    useApiKey().reloadFromStorage()
    useConnections().stripCredentialsForLock()
  } catch (err) {
    console.warn('[nexow] could not clear decrypted secrets after locking', err)
  }
}

/**
 * The mirror image: everything dropPlaintextConsumers emptied has to be re-read
 * once the vault opens, or the UI stays degraded — connections listed as
 * "credentials unavailable", private-mode AI missing its key — until something
 * else happens to reload it.
 *
 * Not gated on isCloudMode(): a privacy-mode read issued while locked parks on the
 * unlock gate rather than failing, so re-reading here is redundant but harmless,
 * and skipping it would strand any consumer whose read resolved empty instead.
 */
async function rehydrateAfterUnlock(): Promise<void> {
  try {
    useApiKey().reloadFromStorage()
    await useConnections().reloadFromStorage()
    // TOKEN_REFRESHED / registerActive while locked could not re-seal (writers
    // fail fast). Catch the banked switcher copy up to the live session before
    // any account switch can replay a consumed refresh token.
    await useAccounts().syncActiveSession()
    // Only after the store holds real credentials again: a stream reopened earlier
    // would race the reload and could re-resolve against a credential-less listing.
    hubUnlock()
  } catch (err) {
    console.warn('[nexow] could not reload secrets after unlocking', err)
    hubUnlock()
  }
}

export type AppLockStatus = 'unknown' | 'disabled' | 'locked' | 'unlocked'

type LockMessage =
  | { t: 'hello' }
  | { t: 'locked' }
  | { t: 'config' }
  | { t: 'active' }
  | { t: 'unlocked'; id: string; key: CryptoKey }

const _status = ref<AppLockStatus>('unknown')

/**
 * The one place the status changes — because two things hang off every transition,
 * not one: the glass, and the BOOT GATE. While the status is 'locked' the app
 * behind the glass does not hydrate or mount at all (see appLockGate), so a
 * transition that updated the ref alone would either leave the workspace booting
 * under the keypad or strand it after the PIN landed.
 *
 * 'unknown' is deliberately not routed through here: it is the pre-keyring boot
 * window, where the gate's own localStorage hint is the better answer.
 */
function setStatus(next: Exclude<AppLockStatus, 'unknown'>): void {
  _status.value = next
  setAppLockedForBoot(next === 'locked')
}

const _failCount = ref(0)
const _cooldownUntil = ref(0)
const _autoLockMs = ref(0)
const _skipMs = ref<number | null>(null)
const _skipUntil = ref<number | null>(null)
const _busy = ref(false)
let _wired = false
let _bc: BroadcastChannel | null = null

// ---- auto-lock ---------------------------------------------------------------
// One mechanism covers both "idle at the keyboard" and "tab left in the
// background": activity stamps a timestamp, a coarse timer locks once the gap
// exceeds the timeout. A hidden tab simply stops stamping, so returning to it
// after too long locks on the next tick.
const IDLE_TICK_MS = 15_000
/** Don't spend a BroadcastChannel post on every mousemove. */
const ACTIVITY_BROADCAST_MS = 30_000
// pointermove included on purpose: someone reading a dashboard without clicking
// is still present, and locking them out mid-read would be the feature's most
// annoying failure. It only stamps a timestamp; the broadcast is throttled.
const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const

let _lastActivity = Date.now()
let _lastActivityPost = 0
let _idleTimer: ReturnType<typeof setInterval> | null = null

/** Run on every lock, synchronously, after the agentic loops are aborted. Registered by
 *  features that would otherwise keep acting in a sealed tab (Kwami's voice session)
 *  — a registry instead of an import, so this module never pulls their graphs in. */
const _onLock = new Set<() => void>()
export function onAppLocked(fn: () => void): () => void {
  _onLock.add(fn)
  return () => _onLock.delete(fn)
}

/** Someone is using the app without pointer or keyboard — talking to Kwami. Keeps the
 *  auto-lock from locking a person out mid-conversation. */
export function noteAppActivity(): void {
  noteActivity()
}

function noteActivity(broadcast = true): void {
  _lastActivity = Date.now()
  // Tabs share one lock, so they must share one idea of "the user is here" —
  // otherwise a forgotten background tab idles out and locks the tab being
  // actively used.
  if (broadcast && _lastActivity - _lastActivityPost > ACTIVITY_BROADCAST_MS) {
    _lastActivityPost = _lastActivity
    post({ t: 'active' })
  }
}

function onActivity(): void {
  noteActivity()
}

/**
 * Re-check the moment the tab comes back, BEFORE any input can reset the clock.
 * Background timers are throttled (and a frozen tab's may not run at all), so a
 * tab hidden past its timeout could otherwise be revived by the returning user's
 * first pointermove and never lock at all.
 */
function onVisibility(): void {
  if (document.visibilityState === 'visible') idleTick()
}

function idleTick(): void {
  if (_status.value !== 'unlocked') return
  // A live skip window is an absolute date, not an idle timeout — don't lock
  // just because the pointer went still, and do lock the moment the date lands
  // (background tabs throttle this timer; visibilitychange re-checks on return).
  if (_skipUntil.value) {
    if (Date.now() >= _skipUntil.value) void lockNow()
    return
  }
  const timeout = _autoLockMs.value
  if (!timeout) return
  if (Date.now() - _lastActivity < timeout) return
  void lockNow()
}

function startIdleWatch(): void {
  if (_idleTimer) return
  _lastActivity = Date.now()
  if (typeof window !== 'undefined') {
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, onActivity, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
  }
  _idleTimer = setInterval(idleTick, IDLE_TICK_MS)
}

function stopIdleWatch(): void {
  if (_idleTimer) clearInterval(_idleTimer)
  _idleTimer = null
  if (typeof window !== 'undefined') {
    for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onActivity, true)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

/** Watch only while there's something to auto-lock (idle timeout or a skip date). */
function syncIdleWatch(): void {
  if (!import.meta.client) return
  const skipActive = !!_skipUntil.value && _skipUntil.value > Date.now()
  if (_status.value === 'unlocked' && (_autoLockMs.value > 0 || skipActive)) startIdleWatch()
  else stopIdleWatch()
}

function post(msg: LockMessage): void {
  try {
    _bc?.postMessage(msg)
  } catch {
    /* a sibling that can't hear stays consistent via its own keyring reads */
  }
}

async function onMessage(msg: LockMessage): Promise<void> {
  if (msg?.t === 'hello') {
    const active = await grabUnlockedActiveKey()
    if (active) post({ t: 'unlocked', ...active })
    return
  }
  if (msg?.t === 'unlocked') {
    await adoptUnlockedKey(msg.id, msg.key)
    invalidateVaultCaches()
    await refresh()
    if (_status.value === 'unlocked') void rehydrateAfterUnlock()
    return
  }
  if (msg?.t === 'locked') {
    await lockVault()
    resetVaultSecretsCache()
    await refresh()
    dropPlaintextConsumers()
    return
  }
  if (msg?.t === 'active') {
    // A sibling tab saw the user; don't re-broadcast or tabs would ping-pong.
    noteActivity(false)
    return
  }
  if (msg?.t === 'config') {
    invalidateVaultCaches()
    await armVaultGateIfLocked()
    await refresh()
  }
}

/** Re-derive status/throttle refs from the keyring (the source of truth) and
 *  keep the first-paint hint honest. */
async function refresh(): Promise<void> {
  try {
    const st = await appLockState()
    _failCount.value = st.failCount
    _cooldownUntil.value = st.retryAt
    _autoLockMs.value = st.autoLockMs
    _skipMs.value = st.skipMs
    _skipUntil.value = st.skipUntil
    setStatus(!st.enabled ? 'disabled' : st.locked ? 'locked' : 'unlocked')
    setAppLockHint(st.enabled)
    syncIdleWatch()
  } catch (err) {
    // An unreadable keyring must fail OPEN for the UI (there is nothing a PIN
    // could decrypt anyway) — the sealed stores still won't open without keys.
    // Failing open matters more since the boot waits on this status: a keyring
    // this tab cannot read would otherwise hold the app at a splash forever,
    // behind glass whose PIN could not unlock anything either.
    console.warn('[nexow] could not read the app-lock state', err)
    if (_status.value === 'unknown' || _status.value === 'locked') setStatus('disabled')
  }
}

function initAppLock(): void {
  if (!import.meta.client || _wired) return
  _wired = true
  // Synchronous hint first: a locked boot's first paint is already glass.
  if (readAppLockHint()) setStatus('locked')
  try {
    _bc = new BroadcastChannel('nexow-applock')
    _bc.onmessage = (e: MessageEvent<LockMessage>) => void onMessage(e.data)
  } catch {
    _bc = null
  }
  // One place decides whether the idle watch should be running.
  watch([_status, _autoLockMs, _skipUntil], syncIdleWatch)
  void (async () => {
    // refresh() must run even if the keyring read throws: it is what corrects a
    // stale "locked" hint, and the boot is parked behind that status.
    let locked = false
    try {
      locked = await armVaultGateIfLocked()
    } catch (err) {
      console.warn('[nexow] could not arm the vault gate', err)
    }
    await refresh()
    // Maybe a sibling tab is already unlocked — ask before demanding the PIN.
    if (locked) post({ t: 'hello' })
  })()
}

async function unlock(pin: string): Promise<UnlockAttempt> {
  _busy.value = true
  try {
    const res = await attemptUnlock(pin)
    _failCount.value = res.failCount
    _cooldownUntil.value = res.retryAt
    if (res.ok) {
      // Optimistic so the glass drops immediately; refresh() then reconciles
      // with the keyring (and picks up the auto-lock setting). This is also what
      // starts the boot the glass was holding — before the awaits below, so the
      // hydration request is on the wire while the pane is still fading out.
      setStatus('unlocked')
      await applyUnlockSkip(_skipMs.value)
      const active = await grabUnlockedActiveKey()
      if (active) post({ t: 'unlocked', ...active })
      void rehydrateAfterUnlock()
      await refresh()
    }
    return res
  } finally {
    _busy.value = false
  }
}

/** Verify a PIN without changing anything (the settings dialogs' step gate).
 *  Same primitive and same persisted throttle as the lock screen. */
async function verify(pin: string): Promise<UnlockAttempt> {
  const res = await attemptUnlock(pin)
  _failCount.value = res.failCount
  _cooldownUntil.value = res.retryAt
  return res
}

async function enable(pin: string): Promise<void> {
  _busy.value = true
  try {
    await enableAppLock(pin)
    await refresh()
    post({ t: 'config' })
    const active = await grabUnlockedActiveKey()
    if (active) post({ t: 'unlocked', ...active })
  } finally {
    _busy.value = false
  }
}

/** Verify `pin` (shared throttle) and turn App Lock off. False = wrong PIN. */
async function disable(pin: string): Promise<UnlockAttempt> {
  _busy.value = true
  try {
    const res = await attemptUnlock(pin)
    _failCount.value = res.failCount
    _cooldownUntil.value = res.retryAt
    if (!res.ok) return res
    await disableAppLock()
    await refresh()
    post({ t: 'config' })
    return res
  } finally {
    _busy.value = false
  }
}

/** Verify the current PIN (shared throttle) and rotate onto a new one. */
async function changePin(current: string, next: string): Promise<UnlockAttempt> {
  _busy.value = true
  try {
    const res = await attemptUnlock(current)
    _failCount.value = res.failCount
    _cooldownUntil.value = res.retryAt
    if (!res.ok) return res
    await changeAppLockPin(next)
    post({ t: 'config' })
    const active = await grabUnlockedActiveKey()
    if (active) post({ t: 'unlocked', ...active })
    return res
  } finally {
    _busy.value = false
  }
}

/** Drop the keys from memory everywhere — the glass comes up on every tab.
 *  No-op unless App Lock is on, so a stray shortcut press can't strand a user
 *  behind a PIN they never set. */
async function lockNow(): Promise<void> {
  if (_status.value !== 'unlocked') return
  // A manual (or expired-skip) lock ends the window so a reload cannot
  // re-adopt the parked session key.
  await clearUnlockSkip()
  await lockVault()
  // Also drop the tab's plaintext view of the CLOUD vault. Those secrets have no
  // device key gating them, so this — plus the read paths refusing while locked
  // (deviceVault.isVaultLockedSync) — is what keeps them unreachable. The live
  // SESSION is still out of App Lock's scope; see docs/app-lock.md.
  resetVaultSecretsCache()
  setStatus('locked')
  post({ t: 'locked' })
  // Fire-and-forget: the glass must go up on this tick, not after a vault re-read.
  dropPlaintextConsumers()
}

/** Change the inactivity timeout (ms; 0 = manual only). */
async function setAutoLock(ms: number): Promise<void> {
  await setAutoLockMs(ms)
  await refresh()
}

/** Persist the lock-screen "don't ask again" radio. Applied on the next unlock. */
async function setSkipPreference(ms: number | null): Promise<void> {
  _skipMs.value = ms && ms > 0 ? ms : null
  await setSkipLockMs(_skipMs.value)
}

/** The forgotten-PIN escape hatch: erase the wrapped key (and with it every
 *  sealed secret), then report 'disabled'. The CALLER must follow with a
 *  sign-out + reload — the live session must not survive a lock it bypassed. */
async function wipeAndDisable(): Promise<void> {
  _busy.value = true
  try {
    await wipeAppLock()
    resetVaultSecretsCache()
    setStatus('disabled')
    post({ t: 'config' })
  } finally {
    _busy.value = false
  }
}

export function useAppLock() {
  return {
    status: _status,
    /** The glass overlay renders iff this is true. */
    locked: computed(() => _status.value === 'locked'),
    enabled: computed(() => _status.value === 'locked' || _status.value === 'unlocked'),
    failCount: _failCount,
    cooldownUntil: _cooldownUntil,
    autoLockMs: _autoLockMs,
    skipMs: _skipMs,
    skipUntil: _skipUntil,
    busy: _busy,
    initAppLock,
    refresh,
    unlock,
    verify,
    enable,
    disable,
    changePin,
    lockNow,
    setAutoLock,
    setSkipPreference,
    wipeAndDisable
  }
}

/** Test hook: stand in for a real user gesture (node tests have no window). */
export function __noteAppLockActivityForTests(): void {
  noteActivity()
}

/** Test hook: unwire the singleton (channel included) between suites. */
export function __resetAppLockForTests(): void {
  stopIdleWatch()
  __resetAppLockGateForTests()
  _wired = false
  _status.value = 'unknown'
  _autoLockMs.value = 0
  _skipMs.value = null
  _skipUntil.value = null
  _failCount.value = 0
  _cooldownUntil.value = 0
  _busy.value = false
  try {
    _bc?.close()
  } catch {
    /* already closed */
  }
  _bc = null
}
