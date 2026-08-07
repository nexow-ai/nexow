// Camera capture: a live preview the user shoots a still from.
//
// Distinct from `<input type="file" accept="image/*" capture>`, which hands the
// whole interaction to the OS camera app. That's the right tool when any photo
// will do; this is the right tool when the app needs to stay in control of the
// moment — scanning a QR code out of the viewfinder (useBarcodeScanner drives
// this composable), or shooting an avatar against an in-app crop guide.
//
// Streams are a leak risk with teeth: a MediaStream left running keeps the
// camera LED on after the modal closes, which users read (correctly) as an app
// spying on them. stop() is therefore idempotent and wired to unmount.

export interface CameraStartOptions {
  /** 'environment' = rear camera (scanning), 'user' = selfie (avatars). */
  facing?: 'environment' | 'user'
  /** Ideal capture width; the browser picks the nearest supported mode. */
  width?: number
}

export type CameraError = 'denied' | 'notFound' | 'inUse' | 'unsupported' | 'unknown'

/** Map the DOMException names getUserMedia actually throws onto something the UI
 *  can explain. The names are stable across engines; the messages are not.
 *
 *  Exported because the screen recorder opens its own camera and microphone
 *  tracks (it needs the raw streams, not this composable's preview element) and
 *  must explain the same five failures in the same words. */
export function classifyCameraError(e: unknown): CameraError {
  const name = e instanceof DOMException ? e.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'notFound'
  if (name === 'NotReadableError' || name === 'AbortError') return 'inUse'
  return 'unknown'
}

export function useCamera() {
  const { isSupported } = useNativeCapabilities()

  const cameraSupported = computed(() => isSupported('camera'))
  /**
   * Is this a device whose camera the user actually wants pointed at things —
   * a phone or tablet, rather than a laptop webcam aimed at their face?
   *
   * Decides whether "take a photo" is offered at all. A coarse pointer with a
   * camera is the honest proxy: touch-first hardware essentially always has a
   * rear camera, and desktops essentially never do.
   */
  const handheld = computed(() =>
    cameraSupported.value
    && import.meta.client
    && window.matchMedia?.('(pointer: coarse)').matches === true
  )
  const cameraActive = ref(false)
  const cameraError = ref<CameraError | null>(null)
  /** Bind to a <video> with ref="videoEl"; start() attaches the stream to it. */
  const videoEl = ref<HTMLVideoElement | null>(null)

  let stream: MediaStream | null = null

  async function startCamera(options: CameraStartOptions = {}): Promise<boolean> {
    if (!import.meta.client || !cameraSupported.value) {
      cameraError.value = 'unsupported'
      return false
    }
    stopCamera()
    cameraError.value = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          // `ideal`, not `exact`: a laptop with only a front camera must still
          // work rather than throwing OverconstrainedError.
          facingMode: { ideal: options.facing ?? 'environment' },
          width: { ideal: options.width ?? 1280 }
        },
        audio: false
      })
      if (videoEl.value) {
        videoEl.value.srcObject = stream
        // iOS refuses to play an inline video without both of these, and a
        // paused preview looks exactly like a broken camera.
        videoEl.value.setAttribute('playsinline', 'true')
        videoEl.value.muted = true
        await videoEl.value.play().catch(() => {})
      }
      cameraActive.value = true
      return true
    } catch (e) {
      cameraError.value = classifyCameraError(e)
      stopCamera()
      return false
    }
  }

  /** Release the device. Safe to call twice, and called on unmount. */
  function stopCamera(): void {
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    if (videoEl.value) videoEl.value.srcObject = null
    cameraActive.value = false
  }

  /** Grab the current frame as a JPEG blob. Null when the preview isn't running
   *  or hasn't produced a frame yet (videoWidth is 0 until it has). */
  async function capturePhoto(quality = 0.9): Promise<Blob | null> {
    const video = videoEl.value
    if (!video || !video.videoWidth) return null
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(video, 0, 0)
    return new Promise<Blob | null>((resolve) => {
      canvas.toBlob(blob => resolve(blob), 'image/jpeg', quality)
    })
  }

  /** Which cameras exist. Labels are empty until permission is granted — that's
   *  the spec protecting device fingerprinting, not a bug to work around. */
  async function listCameras(): Promise<MediaDeviceInfo[]> {
    if (!cameraSupported.value || !navigator.mediaDevices.enumerateDevices) return []
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      return devices.filter(d => d.kind === 'videoinput')
    } catch {
      return []
    }
  }

  onBeforeUnmount(stopCamera)

  return {
    videoEl,
    cameraSupported,
    handheld,
    cameraActive,
    cameraError,
    startCamera,
    stopCamera,
    capturePhoto,
    listCameras
  }
}
