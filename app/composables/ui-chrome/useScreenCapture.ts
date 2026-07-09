type ScreenCaptureError = 'unsupported' | 'cancelled' | 'failed'

export interface ScreenCaptureResult {
  file: File
  width: number
  height: number
}

/** Frozen frame for the crop overlay — blob URL, no base64 data URLs. */
export interface ScreenCaptureFrame {
  objectUrl: string
  blob: Blob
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

/** Keep screen captures small — full-screen 4K pipes through here on Linux. */
export const SCREEN_CAPTURE_MAX_PIXELS = 1280 * 720
export const SCREEN_CAPTURE_MAX_EDGE = 1280
const CAPTURE_JPEG_QUALITY = 0.88

function screenshotName(): string {
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, '').replace(/[-:T]/g, '')
  return `nexow-screenshot-${stamp}.jpg`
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

function canvasToJpeg(canvas: HTMLCanvasElement, quality = CAPTURE_JPEG_QUALITY): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('empty-capture'))
    }, 'image/jpeg', quality)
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

/** Release a frame's blob URL. */
export function revokeCaptureFrame(frame: ScreenCaptureFrame | null | undefined) {
  if (frame?.objectUrl) URL.revokeObjectURL(frame.objectUrl)
}

async function grabBitmapFromVideo(video: HTMLVideoElement, outW: number, outH: number): Promise<ImageBitmap> {
  return createImageBitmap(video, { resizeWidth: outW, resizeHeight: outH, resizeQuality: 'medium' })
}

async function bitmapToFrame(bitmap: ImageBitmap): Promise<ScreenCaptureFrame> {
  const width = bitmap.width
  const height = bitmap.height
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    throw new Error('canvas-unavailable')
  }
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const blob = await canvasToJpeg(canvas)
  return { objectUrl: URL.createObjectURL(blob), blob, width, height }
}

async function rasterizeVideoFrame(video: HTMLVideoElement, _stream: MediaStream): Promise<ScreenCaptureFrame> {
  const srcW = video.videoWidth
  const srcH = video.videoHeight
  if (!srcW || !srcH) throw new Error('empty-capture')

  const { width, height } = scaleCaptureDimensions(srcW, srcH)
  const bitmap = await grabBitmapFromVideo(video, width, height)
  return bitmapToFrame(bitmap)
}

/** Crop a region out of a captured frame (image pixel coordinates). */
export async function cropCaptureFrame(
  frame: ScreenCaptureFrame,
  region: CaptureCropRegion
): Promise<ScreenCaptureFrame> {
  const crop = normalizeCropRegion(frame.width, frame.height, region)
  if (!crop) throw new Error('invalid-crop')

  const img = await loadImage(frame.objectUrl)
  const canvas = document.createElement('canvas')
  canvas.width = crop.width
  canvas.height = crop.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas-unavailable')

  ctx.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height)
  const blob = await canvasToJpeg(canvas)
  return { objectUrl: URL.createObjectURL(blob), blob, width: crop.width, height: crop.height }
}

async function frameToResult(frame: ScreenCaptureFrame): Promise<ScreenCaptureResult> {
  const file = new File([frame.blob], screenshotName(), { type: 'image/jpeg' })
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
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { max: SCREEN_CAPTURE_MAX_EDGE },
        height: { max: SCREEN_CAPTURE_MAX_EDGE },
        frameRate: { max: 1 }
      },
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
    // Yield so the compositor delivers one frame before we read it.
    await new Promise((r) => setTimeout(r, 80))
    const frame = await rasterizeVideoFrame(video, stream)
    return frame
  } catch {
    throw new Error('failed' satisfies ScreenCaptureError)
  } finally {
    stopStream(stream)
    video.srcObject = null
    video.remove()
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

  function clearSession() {
    revokeCaptureFrame(cropSession.value)
    cropSession.value = null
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
      clearSession()
      clearPending()
    }
  }

  async function confirmCropCapture(region: CaptureCropRegion) {
    const frame = cropSession.value
    if (!frame || !pendingResolve) return
    try {
      const cropped = await cropCaptureFrame(frame, region)
      pendingResolve(await frameToResult(cropped))
      revokeCaptureFrame(cropped)
    } catch {
      pendingReject?.(new Error('failed' satisfies ScreenCaptureError))
    } finally {
      clearSession()
      clearPending()
    }
  }

  function cancelCapture() {
    clearSession()
    pendingReject?.(new Error('cancelled' satisfies ScreenCaptureError))
    clearPending()
  }

  /** Legacy one-shot capture (full frame, no crop step). */
  async function capture(): Promise<ScreenCaptureResult> {
    const frame = await captureScreenFrame()
    try {
      return await frameToResult(frame)
    } finally {
      revokeCaptureFrame(frame)
    }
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
