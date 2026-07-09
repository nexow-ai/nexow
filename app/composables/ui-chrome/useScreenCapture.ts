type ScreenCaptureError = 'unsupported' | 'cancelled' | 'failed'

export interface ScreenCaptureResult {
  file: File
  width: number
  height: number
}

export interface ScreenCaptureFrame {
  dataUrl: string
  width: number
  height: number
}

/** Pixel region inside a captured frame. */
export interface CaptureCropRegion {
  x: number
  y: number
  width: number
  height: number
}

/** Max output pixels — same budget as the widget sandbox capture guard. */
export const SCREEN_CAPTURE_MAX_PIXELS = 4 * 1024 * 1024
/** Max edge length of the saved screenshot. */
export const SCREEN_CAPTURE_MAX_EDGE = 2048

function screenshotName(): string {
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, '').replace(/[-:T]/g, '')
  return `nexow-screenshot-${stamp}.png`
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image-decode-failed'))
    img.src = src
  })
}

/** Downscale native capture dimensions so canvas allocation stays bounded. */
export function scaleCaptureDimensions(
  width: number,
  height: number,
  maxPixels = SCREEN_CAPTURE_MAX_PIXELS,
  maxEdge = SCREEN_CAPTURE_MAX_EDGE
): { width: number; height: number } {
  if (!width || !height) return { width: 1, height: 1 }
  let w = width
  let h = height
  const pixels = w * h
  if (pixels > maxPixels) {
    const scale = Math.sqrt(maxPixels / pixels)
    w = Math.max(1, Math.floor(w * scale))
    h = Math.max(1, Math.floor(h * scale))
  }
  const longest = Math.max(w, h)
  if (longest > maxEdge) {
    const scale = maxEdge / longest
    w = Math.max(1, Math.floor(w * scale))
    h = Math.max(1, Math.floor(h * scale))
  }
  return { width: w, height: h }
}

/** Clamp a crop rect to the image bounds and enforce a minimum size. */
export function normalizeCropRegion(
  imgW: number,
  imgH: number,
  region: CaptureCropRegion,
  minSize = 8
): CaptureCropRegion | null {
  let x = Math.round(Math.max(0, region.x))
  let y = Math.round(Math.max(0, region.y))
  let width = Math.round(Math.max(0, region.width))
  let height = Math.round(Math.max(0, region.height))
  if (x + width > imgW) width = imgW - x
  if (y + height > imgH) height = imgH - y
  if (width < minSize || height < minSize) return null
  return { x, y, width, height }
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('empty-capture'))
    }, 'image/png')
  })
}

function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop()
    } catch {
      // ignore
    }
  })
}

async function rasterizeVideoFrame(video: HTMLVideoElement): Promise<ScreenCaptureFrame> {
  const srcW = video.videoWidth
  const srcH = video.videoHeight
  if (!srcW || !srcH) throw new Error('empty-capture')

  const { width, height } = scaleCaptureDimensions(srcW, srcH)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas-unavailable')

  ctx.drawImage(video, 0, 0, srcW, srcH, 0, 0, width, height)
  const dataUrl = canvas.toDataURL('image/png')
  return { dataUrl, width, height }
}

/** Crop a region out of a captured frame (image pixel coordinates). */
export async function cropCaptureFrame(
  frame: ScreenCaptureFrame,
  region: CaptureCropRegion
): Promise<ScreenCaptureFrame> {
  const crop = normalizeCropRegion(frame.width, frame.height, region)
  if (!crop) throw new Error('invalid-crop')

  const img = await loadImage(frame.dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = crop.width
  canvas.height = crop.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas-unavailable')

  ctx.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height)
  return { dataUrl: canvas.toDataURL('image/png'), width: crop.width, height: crop.height }
}

async function frameToResult(frame: ScreenCaptureFrame): Promise<ScreenCaptureResult> {
  const blob = await fetch(frame.dataUrl).then((r) => r.blob())
  const file = new File([blob], screenshotName(), { type: 'image/png' })
  return { file, width: frame.width, height: frame.height }
}

/** Grab one frame via the browser's native screen/window/tab picker. */
export async function captureScreenFrame(): Promise<ScreenCaptureFrame> {
  if (!import.meta.client || !navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('unsupported' satisfies ScreenCaptureError)
  }

  let stream: MediaStream | null = null
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true

  try {
    // No preferCurrentTab — let the user pick Entire Screen, a window, or a tab.
    // Downscale when rasterizing so even a 4K pick stays within memory bounds.
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { max: 5 } },
      audio: false
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      throw new Error('cancelled' satisfies ScreenCaptureError)
    }
    throw new Error('failed' satisfies ScreenCaptureError)
  }

  video.srcObject = stream

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('video-load-failed'))
    })
    await video.play()
    await new Promise(requestAnimationFrame)
    return await rasterizeVideoFrame(video)
  } catch {
    throw new Error('failed' satisfies ScreenCaptureError)
  } finally {
    stopStream(stream)
    video.srcObject = null
  }
}

export function useScreenCapture() {
  /** Frame waiting for the crop overlay (full image or a region). */
  const cropSession = useState<ScreenCaptureFrame | null>('nexow-screenshot-crop', () => null)

  let pendingResolve: ((result: ScreenCaptureResult) => void) | null = null
  let pendingReject: ((error: Error) => void) | null = null

  function clearPending() {
    pendingResolve = null
    pendingReject = null
  }

  /**
   * Open the native picker, freeze one safe frame, then resolve once the user
   * confirms the full image or a crop region in the overlay.
   */
  async function startCapture(): Promise<ScreenCaptureResult> {
    if (cropSession.value) throw new Error('failed' satisfies ScreenCaptureError)
    const frame = await captureScreenFrame()
    cropSession.value = frame
    return new Promise<ScreenCaptureResult>((resolve, reject) => {
      pendingResolve = resolve
      pendingReject = reject
    })
  }

  async function confirmFullCapture() {
    const frame = cropSession.value
    if (!frame || !pendingResolve) return
    try {
      pendingResolve(await frameToResult(frame))
    } catch {
      pendingReject?.(new Error('failed' satisfies ScreenCaptureError))
    } finally {
      cropSession.value = null
      clearPending()
    }
  }

  async function confirmCropCapture(region: CaptureCropRegion) {
    const frame = cropSession.value
    if (!frame || !pendingResolve) return
    try {
      const cropped = await cropCaptureFrame(frame, region)
      pendingResolve(await frameToResult(cropped))
    } catch {
      pendingReject?.(new Error('failed' satisfies ScreenCaptureError))
    } finally {
      cropSession.value = null
      clearPending()
    }
  }

  function cancelCapture() {
    cropSession.value = null
    pendingReject?.(new Error('cancelled' satisfies ScreenCaptureError))
    clearPending()
  }

  /** Legacy one-shot capture (full frame, no crop step). */
  async function capture(): Promise<ScreenCaptureResult> {
    return frameToResult(await captureScreenFrame())
  }

  function download(file: File) {
    const url = URL.createObjectURL(file)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = file.name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return {
    cropSession,
    startCapture,
    confirmFullCapture,
    confirmCropCapture,
    cancelCapture,
    capture,
    download
  }
}
