// App Lock: a device-level 4-digit PIN that PIN-wraps the device vault key.
//
// This module is the ORCHESTRATION layer over deviceVault's registry primitives:
// enabling rotates every sealed store onto a fresh PIN-wrapped key (so "locked"
// means the stored secrets are ciphertext with no usable key on disk), disabling
// rotates back onto a plain non-extractable key, and unlocking enforces a
// persisted attempt throttle so the keypad can't be hammered. Reactive state and
// cross-tab plumbing live in composables/account/useAppLock; nothing here touches
// Vue.
//
// ROTATION ORDER (crash-safe by roll-forward): the new key + meta land FIRST,
// then the stores re-seal row by row (each envelope names its key, so reads stay
// correct mid-sweep), and the retired keys are deleted LAST — and only when every
// store swept without a systemic failure. A crash in between leaves both keys on
// disk and self-heals: finishVaultRotation() re-runs the sweep after the next
// unlock (or next enable-path call) until the registry is down to one key.
//
// FORGOTTEN PIN: there is deliberately NO bypass. wipeAppLock() destroys the
// wrapped key (making every envelope under it permanently unreadable), re-arms a
// fresh plain key so the app itself keeps working, and the caller signs the
// device out — an intruder gets an empty vault and an auth wall, never the keys.
//
// AUTO-LOCK: the timeout lives in the lock metadata (so it survives reloads and
// is shared by every tab); the idle machinery that acts on it is in useAppLock.
// Enabling starts at DEFAULT_AUTO_LOCK_MS — a lock that only ever engages when
// you remember to ask misses the walked-away-device case it exists for.
//
// CLOUD MODE: these primitives only gate DEVICE keys. Cloud secrets come from the
// server vault under the session cookie, so the cloud read paths additionally
// check deviceVault.isVaultLockedSync() and refuse while locked — see
// docs/app-lock.md for why they refuse rather than await the unlock gate.

import {
  APP_LOCK_HINT_KEY,
  APP_LOCK_SKIP_HINT_KEY,
  clearSessionUnlock,
  createPlainActiveKey,
  createWrappedActiveKey,
  deleteVaultKeys,
  getVaultMeta,
  listVaultKeyIds,
  persistSessionUnlock,
  putVaultMeta,
  readAppLockLockedHint,
  setSkipUntilHint,
  tryUnlockVault,
  vaultLocked,
  type VaultLockMeta
} from '~/utils/security/deviceVault'
import { resealSecretsAtRest } from '~/utils/persistence/settingsDb'
import { resealConnectionCredentialsAtRest } from '~/connections/connectionDb'
import { resealSessionsAtRest } from '~/accounts/db'
import { resealRecoveryCredentialsAtRest } from '~/backup/recovery'

/** Exactly four digits — enforced here so every entry surface agrees. */
export const APP_LOCK_PIN_RE = /^\d{4}$/

/** The device-local "App Lock is on" hint. Defined by deviceVault (which seeds
 *  its synchronous locked flag from it) and re-exported here as the name the rest
 *  of the app uses. */
export { APP_LOCK_HINT_KEY, APP_LOCK_SKIP_HINT_KEY }

/** Auto-lock choices offered in Settings, in ms. 0 = never (manual only). */
export const AUTO_LOCK_CHOICES = [0, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const
/** What turning App Lock on starts with. */
export const DEFAULT_AUTO_LOCK_MS = 15 * 60_000

/** "Don't ask again" durations on the lock-screen radio group, in ms. */
export const SKIP_LOCK_CHOICES = [
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  4 * 60 * 60_000,
  24 * 60 * 60_000,
  7 * 24 * 60 * 60_000
] as const
export type SkipLockMs = (typeof SKIP_LOCK_CHOICES)[number]

/** Free attempts before the cooldown starts, then 15s doubling per failure,
 *  capped at 10 minutes. Persisted (vault meta) so a reload doesn't reset it. */
const FREE_ATTEMPTS = 5
const BASE_COOLDOWN_MS = 15_000
const MAX_COOLDOWN_MS = 10 * 60_000

export function cooldownFor(failCount: number): number {
  if (failCount < FREE_ATTEMPTS) return 0
  return Math.min(BASE_COOLDOWN_MS * 2 ** (failCount - FREE_ATTEMPTS), MAX_COOLDOWN_MS)
}

export interface UnlockAttempt {
  ok: boolean
  /** Consecutive failures so far (0 after a success). */
  failCount: number
  /** unix ms until which further attempts are refused, 0 when none. */
  retryAt: number
  /** True when the attempt was refused by the cooldown without testing the PIN. */
  throttled: boolean
}

export interface AppLockState {
  enabled: boolean
  locked: boolean
  failCount: number
  retryAt: number
  autoLockMs: number
  /** Last-chosen skip duration (the radio group). null = none selected. */
  skipMs: number | null
  /** unix ms until which this device stays unlocked. null = no skip window. */
  skipUntil: number | null
}

/** What the UI needs to render lock state, straight from the keyring. */
export async function appLockState(): Promise<AppLockState> {
  const meta = await getVaultMeta()
  const enabled = !!meta.lock
  const skipUntil = meta.lock?.skipUntil && meta.lock.skipUntil > Date.now() ? meta.lock.skipUntil : null
  return {
    enabled,
    locked: enabled && (await vaultLocked()),
    failCount: meta.lock?.failCount ?? 0,
    retryAt: meta.lock?.lockedUntil ?? 0,
    autoLockMs: meta.lock?.autoLockMs ?? 0,
    skipMs: meta.lock?.skipMs ?? null,
    skipUntil
  }
}

/** Set the inactivity timeout (0 = manual locking only). No-op when App Lock is
 *  off — the setting only means something alongside a PIN. */
export async function setAutoLockMs(ms: number): Promise<void> {
  const meta = await getVaultMeta()
  if (!meta.lock) return
  await putVaultMeta({ ...meta, lock: { ...meta.lock, autoLockMs: Math.max(0, Math.floor(ms)) } })
}

/** Persist the lock-screen radio selection. Does not start a skip window —
 *  that happens on the next successful unlock via applyUnlockSkip. */
export async function setSkipLockMs(ms: number | null): Promise<void> {
  const meta = await getVaultMeta()
  if (!meta.lock) return
  const skipMs = ms && ms > 0 ? Math.floor(ms) : null
  await putVaultMeta({ ...meta, lock: { ...meta.lock, skipMs } })
}

/**
 * After a successful PIN: start (or clear) the device-local skip window.
 * A chosen duration writes skipUntil and parks a session key so this device
 * does not ask again until that date. Empty/null clears skipUntil so the
 * next lock follows the usual idle / manual rules.
 */
export async function applyUnlockSkip(ms: number | null): Promise<number | null> {
  const meta = await getVaultMeta()
  if (!meta.lock) return null
  const skipMs = ms && ms > 0 ? Math.floor(ms) : null
  const skipUntil = skipMs ? Date.now() + skipMs : null
  await putVaultMeta({ ...meta, lock: { ...meta.lock, skipMs, skipUntil } })
  if (skipUntil) {
    try {
      await persistSessionUnlock()
    } catch (err) {
      console.warn('[nexow] could not persist the skip-unlock key', err)
    }
    setSkipUntilHint(skipUntil)
  } else {
    await clearSessionUnlock()
    setSkipUntilHint(null)
  }
  return skipUntil
}

/** End the skip window without touching the radio preference — Lock now,
 *  expiry, or a rotation that voids the parked session key. */
export async function clearUnlockSkip(): Promise<void> {
  const meta = await getVaultMeta()
  if (meta.lock && meta.lock.skipUntil) {
    await putVaultMeta({ ...meta, lock: { ...meta.lock, skipUntil: null } })
  }
  await clearSessionUnlock()
  setSkipUntilHint(null)
}

/**
 * Re-seal every store onto the active key. Row-level failures are tolerated (an
 * unopenable row was already dead and stays untouched); a STORE-level failure
 * (dead DB, quota) makes the pass "not clean" so the caller keeps the retired
 * keys — deleting them after a half-swept store would kill its rows for real.
 */
async function resealAllStores(): Promise<boolean> {
  let clean = true
  const sweeps: [string, () => Promise<void>][] = [
    ['settings', resealSecretsAtRest],
    ['connections', resealConnectionCredentialsAtRest],
    ['accounts', resealSessionsAtRest],
    ['recovery', resealRecoveryCredentialsAtRest]
  ]
  for (const [label, sweep] of sweeps) {
    try {
      await sweep()
    } catch (err) {
      clean = false
      console.warn(`[nexow] app-lock key rotation could not sweep the ${label} store`, err)
    }
  }
  return clean
}

/** Sweep the stores onto the active key and, iff every store swept clean, delete
 *  the retired keys. Safe to call repeatedly; also the crash-recovery path. */
export async function finishVaultRotation(): Promise<void> {
  const meta = await getVaultMeta()
  const retired = (await listVaultKeyIds()).filter((id) => id !== meta.activeKeyId)
  if (!retired.length) return
  if (await resealAllStores()) await deleteVaultKeys(retired)
}

/** Turn App Lock on: rotate onto a PIN-wrapped key. The tab stays unlocked.
 *  Starts with a 15-minute auto-lock — a lock that only ever engages when you
 *  remember to ask misses the case it exists for (a walked-away-from device). */
export async function enableAppLock(pin: string): Promise<void> {
  if (!APP_LOCK_PIN_RE.test(pin)) throw new Error('PIN must be 4 digits')
  const meta = await getVaultMeta()
  if (meta.lock) throw new Error('app lock is already enabled')
  await createWrappedActiveKey(pin)
  await setAutoLockMs(DEFAULT_AUTO_LOCK_MS)
  await finishVaultRotation()
  setAppLockHint(true)
}

/** Turn App Lock off (vault must be unlocked): rotate back onto a plain key. */
export async function disableAppLock(): Promise<void> {
  const meta = await getVaultMeta()
  if (!meta.lock) return
  if (await vaultLocked()) throw new Error('unlock the vault before disabling app lock')
  await createPlainActiveKey()
  await finishVaultRotation()
  setAppLockHint(false)
}

/** Rotate onto a fresh key wrapped under a NEW pin (vault must be unlocked; the
 *  caller has already verified the current PIN via attemptUnlock). */
export async function changeAppLockPin(pin: string): Promise<void> {
  if (!APP_LOCK_PIN_RE.test(pin)) throw new Error('PIN must be 4 digits')
  const meta = await getVaultMeta()
  if (!meta.lock) throw new Error('app lock is not enabled')
  if (await vaultLocked()) throw new Error('unlock the vault before changing the PIN')
  await createWrappedActiveKey(pin)
  await finishVaultRotation()
}

/**
 * One PIN attempt against the persisted throttle. Also the "verify the current
 * PIN" primitive for change/disable — tryUnlockVault is idempotent while
 * unlocked, and sharing the throttle means the settings dialogs are not a
 * cheaper guessing oracle than the lock screen.
 */
export async function attemptUnlock(pin: string): Promise<UnlockAttempt> {
  const meta = await getVaultMeta()
  const lock: VaultLockMeta = meta.lock ?? { failCount: 0, lockedUntil: 0 }
  const now = Date.now()
  if (lock.lockedUntil > now) {
    return { ok: false, failCount: lock.failCount, retryAt: lock.lockedUntil, throttled: true }
  }
  const ok = APP_LOCK_PIN_RE.test(pin) && (await tryUnlockVault(pin))
  const failCount = ok ? 0 : lock.failCount + 1
  const retryAt = ok ? 0 : failCount >= FREE_ATTEMPTS ? now + cooldownFor(failCount) : 0
  // Only persist bookkeeping while App Lock is actually on — a stray attempt on a
  // plain-key vault must not write `lock` meta and make the vault look enabled.
  // Spread `lock` so recording an attempt can't drop the auto-lock setting.
  if (meta.lock) await putVaultMeta({ ...meta, lock: { ...lock, failCount, lockedUntil: retryAt } })
  if (ok) {
    // Crash-recovery: a rotation that died mid-sweep left retired keys behind;
    // now that the vault is open again, finish it in the background.
    void finishVaultRotation().catch(() => {})
  }
  return { ok, failCount, retryAt, throttled: false }
}

/**
 * The forgotten-PIN escape hatch: destroy the wrapped key and every secret under
 * it, then hand the app a fresh plain key so it keeps working. Deliberately NOT
 * an unlock — the glass comes down because there is nothing left to protect.
 * The composable follows this with a sign-out so the live session can't be used
 * to read the cloud vault either.
 */
export async function wipeAppLock(): Promise<void> {
  // createPlainActiveKey writes lock-free meta, so this also turns App Lock off.
  const id = await createPlainActiveKey()
  // The retired wrapped key is gone for good — envelopes under it become
  // permanently unreadable, which every store already treats as "absent".
  await deleteVaultKeys((await listVaultKeyIds()).filter((k) => k !== id))
  setAppLockHint(false)
}

export function readAppLockHint(): boolean {
  return readAppLockLockedHint()
}

export function setAppLockHint(on: boolean): void {
  try {
    if (on) localStorage.setItem(APP_LOCK_HINT_KEY, '1')
    else localStorage.removeItem(APP_LOCK_HINT_KEY)
  } catch {
    /* private-mode storage failures only cost the first-paint hint */
  }
}
