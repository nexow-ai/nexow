import type { SaveOutcome } from '~/composables/native/useFilePicker'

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

/** Max output pixels for a dashboard screenshot composite. */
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

/** Downscale dimensions so canvas allocation stays bounded. */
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
  const x = Math.round(Math.max(0, region.x))
  const y = Math.round(Math.max(0, region.y))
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

/** Release a frame's blob URL. */
export function revokeCaptureFrame(frame: ScreenCaptureFrame | null | undefined) {
  if (frame?.objectUrl) URL.revokeObjectURL(frame.objectUrl)
}

function findDashboardCanvas(dashboardId: string): HTMLElement | null {
  return document.querySelector(
    `[data-nexow-dashboard-canvas][data-dashboard-id="${CSS.escape(dashboardId)}"]`
  )
}

/**
 * Capture the active dashboard by compositing each live widget's sandbox PNG —
 * the same safe path as Download image. Does NOT use getDisplayMedia (which can
 * OOM-kill Chrome on Ubuntu when Entire Screen is picked at native resolution).
 */
export async function captureDashboardFrame(dashboardId: string): Promise<ScreenCaptureFrame> {
  if (!import.meta.client) throw new Error('unsupported' satisfies ScreenCaptureError)

  const container = findDashboardCanvas(dashboardId)
  if (!container) throw new Error('failed' satisfies ScreenCaptureError)
  const rect = container.getBoundingClientRect()
  if (!rect.width || !rect.height) throw new Error('failed' satisfies ScreenCaptureError)

  const { renderDashboardShot } = useWidgetCapture()
  const canvas = await renderDashboardShot(container, SCREEN_CAPTURE_MAX_EDGE)
  const blob = await canvasToJpeg(canvas)
  return {
    objectUrl: URL.createObjectURL(blob),
    blob,
    width: canvas.width,
    height: canvas.height
  }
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

// The awaiting `startCapture()` promise, at MODULE scope on purpose. `cropSession`
// is shared `useState`, but the toolbar and the crop overlay each call
// useScreenCapture() from their own setup — so a per-call `let` would leave the
// overlay's confirm handlers looking at their own empty slot while the toolbar's
// promise hung forever. Same reasoning as useWidgetCapture's module-level registry.
let pendingResolve: ((result: ScreenCaptureResult) => void) | null = null
let pendingReject: ((error: Error) => void) | null = null

function clearPending() {
  pendingResolve = null
  pendingReject = null
}

/** Test hook: drop any awaiting capture promise between cases. */
export function __resetCaptureSessionForTests() {
  clearPending()
}

export function useScreenCapture() {
  /** Frame waiting for the crop overlay (full image or a region). */
  const cropSession = useState<ScreenCaptureFrame | null>('nexow-screenshot-crop', () => null)
  // Resolved here, in setup, rather than inside download(): that runs from a toast
  // action long after the component's setup has finished, where a composable call
  // has no instance to resolve against.
  const { saveFile } = useFilePicker()

  function clearSession() {
    revokeCaptureFrame(cropSession.value)
    cropSession.value = null
  }

  /**
   * Capture the active dashboard, then resolve once the user confirms the full
   * image or a crop region in the overlay.
   */
  async function startCapture(): Promise<ScreenCaptureResult> {
    if (cropSession.value) throw new Error('failed' satisfies ScreenCaptureError)
    const { activeDashboard } = useDashboards()
    const dashboardId = activeDashboard.value?.id
    if (!dashboardId) throw new Error('failed' satisfies ScreenCaptureError)

    const frame = await captureDashboardFrame(dashboardId)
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

  /** One-shot capture (full dashboard, no crop step). */
  async function capture(): Promise<ScreenCaptureResult> {
    const { activeDashboard } = useDashboards()
    const dashboardId = activeDashboard.value?.id
    if (!dashboardId) throw new Error('failed' satisfies ScreenCaptureError)
    const frame = await captureDashboardFrame(dashboardId)
    try {
      return await frameToResult(frame)
    } finally {
      revokeCaptureFrame(frame)
    }
  }

  /**
   * Save the shot. Goes through the File System Access picker where it exists
   * (a real Save dialog, a remembered folder) and falls back to a download —
   * the same path the recorder and the backup/theme exporters use, instead of a
   * fourth hand-rolled anchor click. Returns which happened so the caller can
   * word its confirmation honestly ("Saved" and "Downloaded" are different
   * claims, and a cancelled dialog is neither).
   */
  function download(file: File): Promise<SaveOutcome> {
    return saveFile(file, {
      suggestedName: file.name,
      mimeType: file.type || 'image/jpeg',
      extensions: ['.jpg'],
      pickerId: 'nexow-captures'
    })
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
