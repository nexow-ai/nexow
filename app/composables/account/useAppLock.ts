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

import { computed, ref } from 'vue'
import {
  adoptUnlockedKey,
  armVaultGateIfLocked,
  grabUnlockedActiveKey,
  invalidateVaultCaches,
  lockVault
} from '~/utils/security/deviceVault'
import {
  appLockState,
  attemptUnlock,
  changeAppLockPin,
  disableAppLock,
  enableAppLock,
  readAppLockHint,
  setAppLockHint,
  wipeAppLock,
  type UnlockAttempt
} from '~/utils/security/appLock'
import { resetVaultSecretsCache } from '~/sync/vaultCache'

export type AppLockStatus = 'unknown' | 'disabled' | 'locked' | 'unlocked'

type LockMessage =
  | { t: 'hello' }
  | { t: 'locked' }
  | { t: 'config' }
  | { t: 'unlocked'; id: string; key: CryptoKey }

const _status = ref<AppLockStatus>('unknown')
const _failCount = ref(0)
const _cooldownUntil = ref(0)
const _busy = ref(false)
let _wired = false
let _bc: BroadcastChannel | null = null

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
    return
  }
  if (msg?.t === 'locked') {
    await lockVault()
    resetVaultSecretsCache()
    await refresh()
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
    _status.value = !st.enabled ? 'disabled' : st.locked ? 'locked' : 'unlocked'
    setAppLockHint(st.enabled)
  } catch (err) {
    // An unreadable keyring must fail OPEN for the UI (there is nothing a PIN
    // could decrypt anyway) — the sealed stores still won't open without keys.
    console.warn('[nexow] could not read the app-lock state', err)
    if (_status.value === 'unknown' || _status.value === 'locked') _status.value = 'disabled'
  }
}

function initAppLock(): void {
  if (!import.meta.client || _wired) return
  _wired = true
  // Synchronous hint first: a locked boot's first paint is already glass.
  if (readAppLockHint()) _status.value = 'locked'
  try {
    _bc = new BroadcastChannel('nexow-applock')
    _bc.onmessage = (e: MessageEvent<LockMessage>) => void onMessage(e.data)
  } catch {
    _bc = null
  }
  void (async () => {
    const locked = await armVaultGateIfLocked()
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
      _status.value = 'unlocked'
      const active = await grabUnlockedActiveKey()
      if (active) post({ t: 'unlocked', ...active })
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
    _status.value = 'unlocked'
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
    _status.value = 'disabled'
    _failCount.value = 0
    _cooldownUntil.value = 0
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

/** Drop the keys from memory everywhere — the glass comes up on every tab. */
async function lockNow(): Promise<void> {
  await lockVault()
  // Also drop the tab's plaintext view of the CLOUD vault; it re-hydrates from
  // the server after unlock. (The live session itself is out of App Lock's
  // scope — see docs/app-lock.md.)
  resetVaultSecretsCache()
  _status.value = 'locked'
  post({ t: 'locked' })
}

/** The forgotten-PIN escape hatch: erase the wrapped key (and with it every
 *  sealed secret), then report 'disabled'. The CALLER must follow with a
 *  sign-out + reload — the live session must not survive a lock it bypassed. */
async function wipeAndDisable(): Promise<void> {
  _busy.value = true
  try {
    await wipeAppLock()
    resetVaultSecretsCache()
    _status.value = 'disabled'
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
    busy: _busy,
    initAppLock,
    refresh,
    unlock,
    verify,
    enable,
    disable,
    changePin,
    lockNow,
    wipeAndDisable
  }
}

/** Test hook: unwire the singleton (channel included) between suites. */
export function __resetAppLockForTests(): void {
  _wired = false
  _status.value = 'unknown'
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
