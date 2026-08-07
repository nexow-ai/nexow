// Screen Wake Lock: stop the phone dimming while a live dashboard is on screen.
//
// This is the single most "native" thing a market dashboard can do — a screen
// that sleeps every 30s while you're watching a position is the difference
// between an app and a web page. Supported everywhere that matters (Safari
// 16.4+, Chromium), so no fallback is needed; unsupported browsers just never
// show the switch.
//
// The sentinel is fragile by design in the spec: the browser drops it whenever
// the document is hidden (tab switch, screen off, app backgrounded). Re-acquiring
// on visibilitychange is therefore mandatory, not defensive — without it the lock
// silently dies the first time the user checks a message.

// Transient holders (a running screen recording, say) that need the screen awake
// regardless of the user's standing preference. Module-scope so every caller of
// the composable sees the same set — a per-call Set would let one component take
// a hold that another component's release could never find.
const holds = new Set<string>()

export function useWakeLock() {
  const keepAwake = usePersistedBooleanState('nexow-keep-awake', false)
  const { isSupported } = useNativeCapabilities()

  // Whether a sentinel is currently held. Distinct from `keepAwake`, which is
  // only the user's intent: the lock can be lost (hidden tab) while intent stands.
  const wakeLockActive = useState<boolean>('native-wake-lock-active', () => false)
  const wakeLockSupported = computed(() => isSupported('wakeLock'))

  // Module-scope, not reactive state: a WakeLockSentinel is a live handle, and
  // there must be exactly one per document.
  let sentinel: WakeLockSentinel | null = null
  let bound = false

  /** Whether anything at all wants the screen awake right now. */
  function wanted(): boolean {
    return keepAwake.value || holds.size > 0
  }

  async function acquire(): Promise<void> {
    if (!import.meta.client || !wakeLockSupported.value || sentinel) return
    // Requesting while hidden always rejects — wait for the visibility handler.
    if (document.visibilityState !== 'visible') return
    try {
      sentinel = await navigator.wakeLock.request('screen')
      wakeLockActive.value = true
      sentinel.addEventListener('release', () => {
        // Fired both when we release and when the browser takes it back.
        sentinel = null
        wakeLockActive.value = false
      })
    } catch {
      // Low battery, OS power saver, or a policy block. The user asked for it and
      // can't have it; that's not worth a toast on every attempt.
      sentinel = null
      wakeLockActive.value = false
    }
  }

  async function release(): Promise<void> {
    if (!sentinel) return
    try {
      await sentinel.release()
    } catch {
      /* already gone */
    }
    sentinel = null
    wakeLockActive.value = false
  }

  /** Bind intent → sentinel, once per app load (called from the native plugin). */
  function startWakeLockManager(): void {
    if (!import.meta.client || bound) return
    bound = true

    watch(keepAwake, () => { void (wanted() ? acquire() : release()) }, { immediate: true })

    // The whole reason this composable exists: the browser silently drops the
    // sentinel on hide, so coming back must re-arm it. Gating this on `wanted()`
    // rather than on `keepAwake` alone is what keeps a transient hold alive: a
    // recording whose user has the preference OFF would otherwise lose the lock
    // on the first tab switch and never get it back.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && wanted()) void acquire()
    })
  }

  /**
   * Keep the screen awake for the duration of something, independent of the
   * user's own preference. Refcounted by tag, so two holders can't release each
   * other's lock, and releasing never cancels a preference the user set.
   */
  function requestHold(tag: string): void {
    holds.add(tag)
    void acquire()
  }

  function releaseHold(tag: string): void {
    holds.delete(tag)
    if (!wanted()) void release()
  }

  return {
    keepAwake,
    wakeLockActive,
    wakeLockSupported,
    acquire,
    release,
    requestHold,
    releaseHold,
    startWakeLockManager
  }
}
