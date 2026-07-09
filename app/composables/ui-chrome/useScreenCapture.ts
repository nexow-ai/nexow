type ScreenCaptureError = 'unsupported' | 'cancelled' | 'failed'

export interface ScreenCaptureResult {
  file: File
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

export function useScreenCapture() {
  async function capture(): Promise<ScreenCaptureResult> {
    if (!import.meta.client || !navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('unsupported' satisfies ScreenCaptureError)
    }

    let stream: MediaStream | null = null
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true

    try {
      // Ask for a modest stream up front (browsers treat these as hints), then
      // downscale again when rasterizing so a 4K/HiDPI pick can't OOM the tab.
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { max: SCREEN_CAPTURE_MAX_EDGE },
          height: { max: SCREEN_CAPTURE_MAX_EDGE },
          frameRate: { max: 5 }
        },
        audio: false,
        // Chrome: prefer the current tab so the picker is simpler and the stream
        // is less likely to be an enormous multi-monitor desktop capture.
        preferCurrentTab: true
      } as DisplayMediaStreamOptions)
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
      const blob = await canvasToPng(canvas)
      const file = new File([blob], screenshotName(), { type: 'image/png' })
      return { file, width, height }
    } catch {
      throw new Error('failed' satisfies ScreenCaptureError)
    } finally {
      stopStream(stream)
      video.srcObject = null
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

  return { capture, download }
}
