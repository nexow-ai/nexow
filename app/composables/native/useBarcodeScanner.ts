// QR / barcode scanning off the live camera, via the Shape Detection API.
//
// BarcodeDetector is Chromium-only (Android, ChromeOS, and macOS Chrome where it
// borrows the system detector) — Safari and Firefox have neither. There is no
// polyfill worth shipping here: the credible ones are a ~200 KB WASM build of
// ZXing, which is a lot of bundle for a convenience feature. So this degrades
// honestly: `scannerSupported` is false and callers offer paste-a-link instead.
//
// What it's for in Nexow: pointing a phone at a QR code to open a shared
// dashboard, a marketplace asset or a profile without typing a URL — the natural
// "I'm on my laptop, open this on my phone" handoff.

const SCAN_INTERVAL_MS = 220

export function useBarcodeScanner() {
  const { isSupported } = useNativeCapabilities()
  const camera = useCamera()
  const { haptic } = useHaptics()

  const scannerSupported = computed(() => isSupported('barcode') && camera.cameraSupported.value)
  const scanning = ref(false)
  /** The most recent decoded value. */
  const lastScan = ref<string | null>(null)

  let detector: BarcodeDetector | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  /**
   * Open the camera and decode until `onResult` returns true (or stopScan() is
   * called). Polling on a timer rather than requestAnimationFrame: detection is
   * relatively expensive and 4–5 attempts a second reads as instant while
   * leaving the main thread alone on a mid-range phone.
   */
  async function startScan(onResult: (value: string) => boolean | void): Promise<boolean> {
    if (!import.meta.client || !scannerSupported.value) return false
    stopScan()

    try {
      detector = new BarcodeDetector({ formats: ['qr_code', 'ean_13', 'code_128'] })
    } catch {
      // Constructing it can throw even when the global exists (no formats
      // available on this platform build).
      return false
    }

    const ok = await camera.startCamera({ facing: 'environment' })
    if (!ok) return false

    scanning.value = true
    timer = setInterval(async () => {
      const video = camera.videoEl.value
      if (!video || !video.videoWidth || !detector) return
      try {
        const found = await detector.detect(video)
        const value = found[0]?.rawValue
        if (!value) return
        lastScan.value = value
        // The scan is the moment worth confirming: the user is holding the phone
        // at arm's length and may not be looking at the screen.
        haptic('success')
        if (onResult(value) !== false) stopScan()
      } catch {
        // A frame the detector couldn't read. The next tick gets another.
      }
    }, SCAN_INTERVAL_MS)
    return true
  }

  function stopScan(): void {
    if (timer) clearInterval(timer)
    timer = null
    detector = null
    scanning.value = false
    camera.stopCamera()
  }

  onBeforeUnmount(stopScan)

  return {
    videoEl: camera.videoEl,
    cameraError: camera.cameraError,
    scannerSupported,
    scanning,
    lastScan,
    startScan,
    stopScan
  }
}
