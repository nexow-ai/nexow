// The boot gate App Lock holds while the PIN glass is up.
//
// WHY. A locked boot used to run the ENTIRE cloud boot behind the glass: profile
// read → legacy migration → full hydration (every doc of the account) → layout
// sync → AppWorkspace mount → every widget iframe compiling and running its code.
// All of that is main-thread work happening under a keypad the user is trying to
// type into, so the pad stuttered, dropped taps, and eventually froze outright
// while a long task ran. Nothing behind the glass is reachable until the PIN
// lands, so none of it is worth a single frame of the keypad's responsiveness.
//
// It was also a correctness hazard in its own right: the boot chain reads sealed
// stores (migrateLegacy → connection credentials), and openSecret() WAITS on the
// vault's unlock gate — a locked boot could park mid-hydration forever.
//
// SHAPE. `whenAppUnlocked()` is what the boot awaits; it resolves immediately
// unless this device is locked. The initial answer comes from the synchronous
// localStorage hint (the same one that puts the glass up on the first paint), so
// there is no async keyring read between "the plugin wants to boot" and "we know
// whether to hold it". useAppLock owns the truth from then on and pushes every
// status change through `setAppLockedForBoot()` — including the correction when a
// stale hint turns out to name an unlocked (or disabled) vault.
//
// Deliberately tiny and Vue-free: this is imported by a boot plugin, and the
// composable layer pulls in the connections hub, the Copilot session registry and
// the agent run controllers, none of which belong in the first-paint path.

import { APP_LOCK_HINT_KEY } from '~/utils/security/deviceVault'

let locked = readHint()
/** When the hold ended (unix ms), 0 while holding or if it never held. Callers with
 *  their own boot timeouts (the splash's hang fallback) restart their clocks from
 *  here — the boot only really began once the glass came down. */
let releasedAt = 0
let gate: { promise: Promise<void>; resolve: () => void } | null = null

function readHint(): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem(APP_LOCK_HINT_KEY) === '1'
  } catch {
    // Private-mode storage failures only cost the pre-keyring answer: useAppLock's
    // first refresh() corrects it a few milliseconds later.
    return false
  }
}

/** Is the boot being held behind the PIN glass right now? */
export function isAppLockHoldingBoot(): boolean {
  return locked
}

/** Unix ms at which the hold ended (0 = holding, or never held). */
export function appLockBootResumedAt(): number {
  return releasedAt
}

/**
 * Resolves when the app is free to boot: immediately on an unlocked/disabled
 * device, and on the PIN entry (or a sibling tab's unlock) otherwise.
 */
export function whenAppUnlocked(): Promise<void> {
  if (!import.meta.client || !locked) return Promise.resolve()
  if (!gate) {
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    gate = { promise, resolve }
  }
  return gate.promise
}

/** useAppLock's status feed. Releasing is one-way per hold: whoever was waiting
 *  boots now, and a LATER re-lock (auto-lock on an idle app) must not strand the
 *  workspace that is already mounted. */
export function setAppLockedForBoot(next: boolean): void {
  if (next === locked) return
  locked = next
  if (next) return
  releasedAt = Date.now()
  gate?.resolve()
  gate = null
}

/** Test hook: re-seed from the hint and drop any pending waiter. */
export function __resetAppLockGateForTests(): void {
  gate?.resolve()
  gate = null
  releasedAt = 0
  locked = readHint()
}
