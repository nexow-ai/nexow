// The dependency-free core of haptic feedback.
//
// Split out from useHaptics because the buzz is needed from plain modules that
// deliberately have no Nuxt context — useLongPress is the case in point: it
// imports only from `vue` so it can be tested without booting the (slow, flaky)
// Nuxt test environment, and reaching for useState there would end that.
//
// So the user's preference lives in a module-level flag that useHaptics keeps in
// sync with the persisted setting. A plain module calls playHaptic() and the
// switch in Settings → Device still silences it.

const PATTERNS = {
  /** A key press, a dock item, a toggle. Barely there by design. */
  tap: [8],
  /** Picking something up: drag start, long-press fired. */
  pick: [16],
  /** A thing landed where it should — widget snapped, PIN accepted. */
  success: [10, 40, 18],
  /** Something needs a look but isn't broken. */
  warn: [22, 50, 22],
  /** Rejected: wrong PIN, failed save. The only pattern the user should notice. */
  error: [30, 55, 30, 55, 30]
} satisfies Record<string, number[]>

export type HapticPattern = keyof typeof PATTERNS

export const HAPTIC_PATTERNS: Record<HapticPattern, number[]> = PATTERNS

// Default UNMUTED: a phone that can buzz should, and useHaptics corrects this
// from the persisted preference on the first mount.
let muted = false

/** Mirror the user's preference. Called by useHaptics; not for feature code. */
export function setHapticsMuted(value: boolean): void {
  muted = value
}

export function areHapticsMuted(): boolean {
  return muted
}

/** Is there a vibration motor to talk to? False on every iPhone, and on SSR. */
export function hapticsAvailable(): boolean {
  if (typeof navigator === 'undefined') return false
  try {
    return typeof navigator.vibrate === 'function'
  } catch {
    return false
  }
}

/**
 * Buzz. Never throws, never awaits — safe to call inline from an event handler.
 * A silent no-op when muted, unsupported, or refused by the engine (browsers
 * drop vibrate() outside a user gesture). Nothing may depend on it happening.
 */
export function playHaptic(pattern: HapticPattern = 'tap'): void {
  if (muted || !hapticsAvailable()) return
  try {
    navigator.vibrate(PATTERNS[pattern])
  } catch {
    /* engine refused (no gesture / policy) */
  }
}

/** Stop any in-flight pattern. */
export function stopHaptic(): void {
  if (!hapticsAvailable()) return
  try {
    navigator.vibrate(0)
  } catch {}
}
