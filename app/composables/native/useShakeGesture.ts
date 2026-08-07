// Shake the phone to report a bug.
//
// The classic mobile convention (TestFlight, Instabug, half the apps on the App
// Store), and it earns its place here for a specific reason: the moment you want
// to report a bug is the moment the UI is misbehaving, which is exactly when
// finding the menu that opens the report form is hardest. A shake needs no UI at
// all.
//
// iOS 13+ gates DeviceMotionEvent behind an explicit permission that MUST be
// requested from a user gesture — you cannot ask on page load. So this is
// opt-in: the user turns it on in Settings → Device (a tap, i.e. a gesture), and
// the grant is remembered by the browser from then on.

/** Total acceleration delta that counts as a deliberate shake. Tuned to sit well
 *  above walking with the phone in hand and well below "I must flick it hard". */
const SHAKE_THRESHOLD = 22
/** Ignore samples closer together than this — the sensor fires at ~60 Hz and a
 *  single shake spans many frames. */
const SAMPLE_INTERVAL_MS = 120
/** How many threshold crossings inside the window make it a shake, not a bump. */
const REQUIRED_HITS = 3
const HIT_WINDOW_MS = 1000
/** Silence after firing, so one shake opens one form. */
const COOLDOWN_MS = 3000

export function useShakeGesture() {
  const shakeEnabled = usePersistedBooleanState('nexow-shake-to-report', false)
  const { isSupported } = useNativeCapabilities()
  const { haptic } = useHaptics()

  const shakeSupported = computed(() => isSupported('motion'))
  /** iOS reports its permission only after asking; 'unknown' until then. */
  const shakePermission = useState<'unknown' | 'granted' | 'denied'>('native-shake-permission', () => 'unknown')

  let listening = false
  let lastSample = 0
  let lastX = 0
  let lastY = 0
  let lastZ = 0
  let hits: number[] = []
  let mutedUntil = 0
  let onShake: (() => void) | null = null

  function handleMotion(event: DeviceMotionEvent) {
    const now = Date.now()
    if (now - lastSample < SAMPLE_INTERVAL_MS) return
    lastSample = now
    if (now < mutedUntil) return

    // accelerationIncludingGravity, not acceleration: iOS leaves the latter null
    // on most devices. Gravity is a constant offset, and we only look at DELTAS.
    const a = event.accelerationIncludingGravity
    if (!a) return
    const x = a.x ?? 0
    const y = a.y ?? 0
    const z = a.z ?? 0

    const delta = Math.abs(x - lastX) + Math.abs(y - lastY) + Math.abs(z - lastZ)
    lastX = x
    lastY = y
    lastZ = z
    // The very first sample has nothing to compare against; its delta is the raw
    // gravity vector and would trip the threshold every time.
    if (!hits.length && delta > 40) return

    if (delta < SHAKE_THRESHOLD) return
    hits = [...hits.filter(t => now - t < HIT_WINDOW_MS), now]
    if (hits.length < REQUIRED_HITS) return

    hits = []
    mutedUntil = now + COOLDOWN_MS
    haptic('pick')
    onShake?.()
  }

  /**
   * Ask for motion access. Must be called from a user gesture on iOS.
   * Returns true when shakes will now be delivered.
   */
  async function requestShakePermission(): Promise<boolean> {
    if (!import.meta.client || !shakeSupported.value) return false
    const Ctor = window.DeviceMotionEvent as unknown as DeviceMotionEventConstructor | undefined
    // Android/desktop have no gate — motion events just flow.
    if (typeof Ctor?.requestPermission !== 'function') {
      shakePermission.value = 'granted'
      return true
    }
    try {
      const state = await Ctor.requestPermission()
      shakePermission.value = state === 'granted' ? 'granted' : 'denied'
      return state === 'granted'
    } catch {
      shakePermission.value = 'denied'
      return false
    }
  }

  /** Start listening (idempotent). `handler` runs on each detected shake. */
  function startShakeWatch(handler: () => void): void {
    onShake = handler
    if (!import.meta.client || listening || !shakeSupported.value) return
    listening = true
    hits = []
    lastSample = 0
    window.addEventListener('devicemotion', handleMotion)
  }

  function stopShakeWatch(): void {
    if (!listening) return
    listening = false
    window.removeEventListener('devicemotion', handleMotion)
  }

  return {
    shakeEnabled,
    shakeSupported,
    shakePermission,
    requestShakePermission,
    startShakeWatch,
    stopShakeWatch
  }
}
