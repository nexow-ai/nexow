// Haptic feedback (Vibration API) — the Vue-facing half.
//
// Android and desktop Chromium only: iOS Safari has never shipped
// navigator.vibrate, so on iPhone every call here is a silent no-op. That is
// fine and deliberate — haptics are a garnish, never the signal. Nothing in the
// app may depend on a buzz having happened.
//
// The patterns and the actual vibrate() call live in ~/native/haptics, which has
// no Nuxt dependency so plain modules (useLongPress) can buzz too. This
// composable owns the user's preference and keeps that module's mute flag in
// step with it.

import {
  playHaptic,
  setHapticsMuted,
  stopHaptic,
  hapticsAvailable as motorAvailable,
  type HapticPattern
} from '~/native/haptics'

export type { HapticPattern }

export function useHaptics() {
  // Defaults on: a phone that can buzz should, and the switch is one tap away in
  // Settings → Device for anyone who disagrees.
  const hapticsEnabled = usePersistedBooleanState('nexow-haptics', true)
  const { isSupported } = useNativeCapabilities()

  const hapticsAvailable = computed(() => isSupported('haptics'))

  // The persisted value is only known on the client and can change from the
  // settings switch at any time; the plain module needs to hear about both.
  watch(hapticsEnabled, on => setHapticsMuted(!on), { immediate: true })

  /** Buzz. Never throws — call it inline from an event handler. */
  function haptic(pattern: HapticPattern = 'tap'): void {
    if (!hapticsEnabled.value) return
    // Capability comes from the shared probe here (so a stubbed/updated cache is
    // respected), and the core re-checks the motor itself.
    if (!hapticsAvailable.value && !motorAvailable()) return
    playHaptic(pattern)
  }

  /** Stop any in-flight pattern (e.g. the user disabled haptics mid-buzz). */
  function silence(): void {
    stopHaptic()
  }

  return { hapticsEnabled, hapticsAvailable, haptic, silence }
}
