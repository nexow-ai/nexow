// Haptic feedback (Vibration API).
//
// Android and desktop Chromium only — iOS Safari has never shipped
// navigator.vibrate, so on iPhone every call here is a silent no-op. That is
// fine and deliberate: haptics are a garnish, never the signal. Nothing in the
// app may depend on a buzz having happened.
//
// Patterns are named rather than passed as raw millisecond arrays so the whole
// app buzzes with one vocabulary — a "success" feels the same everywhere.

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

export function useHaptics() {
  // Defaults on: a phone that can buzz should, and the switch is one tap away in
  // Settings → Device for anyone who disagrees.
  const hapticsEnabled = usePersistedBooleanState('nexow-haptics', true)
  const { isSupported } = useNativeCapabilities()

  const hapticsAvailable = computed(() => isSupported('haptics'))

  /**
   * Buzz. Never throws, never awaits — call it inline from an event handler.
   * Browsers require a prior user gesture on the page, so a vibrate outside one
   * is dropped by the engine; we don't try to detect that.
   */
  function haptic(pattern: HapticPattern = 'tap'): void {
    if (!hapticsEnabled.value || !hapticsAvailable.value) return
    try {
      navigator.vibrate(PATTERNS[pattern])
    } catch {
      /* engine refused (no gesture / policy) — nothing depends on this */
    }
  }

  /** Stop any in-flight pattern (e.g. the user disabled haptics mid-buzz). */
  function silence(): void {
    if (!hapticsAvailable.value) return
    try {
      navigator.vibrate(0)
    } catch {}
  }

  return { hapticsEnabled, hapticsAvailable, haptic, silence }
}
