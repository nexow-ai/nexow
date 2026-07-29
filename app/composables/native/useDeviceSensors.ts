// The small device APIs that don't each need a file: orientation lock,
// geolocation, network status and idle detection.
//
// Grouped because they share a shape — one call, one permission, one piece of
// state — and because each is a leaf feature the app uses in exactly one place:
//
//   orientation lock — pin a chart-heavy screen to landscape on a phone
//   geolocation      — one-shot coordinates for a widget that asks for them
//   network status   — "you're on a metered connection" before a big fetch
//   idle detection   — hand the App Lock a real "the user walked away" signal
//                      instead of its timer-based guess

export type GeoError = 'denied' | 'unavailable' | 'timeout' | 'unsupported'

export interface Coordinates {
  latitude: number
  longitude: number
  /** Metres. */
  accuracy: number
}

export function useDeviceSensors() {
  const { isSupported } = useNativeCapabilities()

  // ── orientation lock ──────────────────────────────────────────────────────
  const orientationLockSupported = computed(() => isSupported('orientationLock'))
  const orientationLocked = useState<boolean>('native-orientation-locked', () => false)

  /**
   * Pin the screen. Only works in fullscreen or an installed PWA — a browser tab
   * is refused by spec, which is why this reports false rather than throwing.
   */
  async function lockOrientation(to: OrientationLockType = 'landscape'): Promise<boolean> {
    if (!import.meta.client || !orientationLockSupported.value) return false
    try {
      await screen.orientation.lock(to)
      orientationLocked.value = true
      return true
    } catch {
      // NotSupportedError in a plain tab, SecurityError without fullscreen.
      orientationLocked.value = false
      return false
    }
  }

  function unlockOrientation(): void {
    if (!orientationLockSupported.value) return
    try {
      screen.orientation.unlock()
    } catch {}
    orientationLocked.value = false
  }

  // ── geolocation ───────────────────────────────────────────────────────────
  const geolocationSupported = computed(() => isSupported('geolocation'))

  /** One-shot position. Never watches: a dashboard app has no business holding a
   *  continuous location subscription, and a watch left running is a battery and
   *  privacy cost with no feature behind it. */
  function getPosition(timeoutMs = 10_000): Promise<Coordinates | GeoError> {
    if (!import.meta.client || !geolocationSupported.value) return Promise.resolve('unsupported')
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        pos => resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        }),
        (err) => {
          if (err.code === err.PERMISSION_DENIED) resolve('denied')
          else if (err.code === err.TIMEOUT) resolve('timeout')
          else resolve('unavailable')
        },
        { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60_000 }
      )
    })
  }

  // ── network status ────────────────────────────────────────────────────────
  const networkInfoSupported = computed(() => isSupported('network'))
  const online = useState<boolean>('native-online', () => true)
  const effectiveType = useState<string | null>('native-net-type', () => null)
  const saveData = useState<boolean>('native-save-data', () => false)

  /** True when the user has asked the OS to conserve data, or is on 2G. Worth
   *  checking before anything that pulls megabytes (the CCXT chunk, a big
   *  backfill) — not for gating ordinary requests. */
  const constrainedNetwork = computed(() =>
    saveData.value || effectiveType.value === 'slow-2g' || effectiveType.value === '2g'
  )

  function readNetwork(): void {
    if (!import.meta.client) return
    online.value = navigator.onLine
    const conn = navigator.connection
    effectiveType.value = conn?.effectiveType ?? null
    saveData.value = conn?.saveData ?? false
  }

  let networkBound = false

  function startNetworkWatch(): void {
    if (!import.meta.client || networkBound) return
    networkBound = true
    readNetwork()
    window.addEventListener('online', readNetwork)
    window.addEventListener('offline', readNetwork)
    navigator.connection?.addEventListener('change', readNetwork)
  }

  // ── idle detection ────────────────────────────────────────────────────────
  const idleSupported = computed(() => isSupported('idle'))
  const userIdle = useState<boolean>('native-user-idle', () => false)
  const screenLocked = useState<boolean>('native-screen-locked', () => false)

  let idleController: AbortController | null = null

  /**
   * Watch for the user walking away, at OS level. Requires an explicit
   * permission and a user gesture to request it.
   *
   * `thresholdSeconds` has a hard floor of 60 in the spec.
   */
  async function startIdleWatch(thresholdSeconds = 60, onIdle?: () => void): Promise<boolean> {
    if (!import.meta.client || !idleSupported.value) return false
    stopIdleWatch()
    try {
      const state = await IdleDetector.requestPermission()
      if (state !== 'granted') return false
      const detector = new IdleDetector()
      idleController = new AbortController()
      detector.addEventListener('change', () => {
        const away = detector.userState === 'idle' || detector.screenState === 'locked'
        screenLocked.value = detector.screenState === 'locked'
        // Fire only on the transition INTO idle — the event also fires on the way
        // back, and a lock triggered by the user returning would be absurd.
        if (away && !userIdle.value) onIdle?.()
        userIdle.value = away
      })
      await detector.start({ threshold: Math.max(60, thresholdSeconds) * 1000, signal: idleController.signal })
      return true
    } catch {
      idleController = null
      return false
    }
  }

  function stopIdleWatch(): void {
    idleController?.abort()
    idleController = null
    userIdle.value = false
  }

  return {
    orientationLockSupported,
    orientationLocked,
    lockOrientation,
    unlockOrientation,
    geolocationSupported,
    getPosition,
    networkInfoSupported,
    online,
    effectiveType,
    saveData,
    constrainedNetwork,
    readNetwork,
    startNetworkWatch,
    idleSupported,
    userIdle,
    screenLocked,
    startIdleWatch,
    stopIdleWatch
  }
}
