type ScreenCaptureError = 'unsupported' | 'cancelled' | 'failed'

export interface ScreenCaptureResult {
  file: File
  width: number
  height: number
}

function screenshotName(): string {
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, '').replace(/[-:T]/g, '')
  return `nexow-screenshot-${stamp}.png`
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('empty-capture'))
    }, 'image/png')
  })
}

export function useScreenCapture() {
  async function capture(): Promise<ScreenCaptureResult> {
    if (!import.meta.client || !navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('unsupported' satisfies ScreenCaptureError)
    }

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    }
    catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        throw new Error('cancelled' satisfies ScreenCaptureError)
      }
      throw new Error('failed' satisfies ScreenCaptureError)
    }

    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream

    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve()
        video.onerror = () => reject(new Error('video-load-failed'))
      })
      await video.play()
      await new Promise(requestAnimationFrame)

      const width = video.videoWidth
      const height = video.videoHeight
      if (!width || !height) throw new Error('empty-capture')

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('canvas-unavailable')

      ctx.drawImage(video, 0, 0, width, height)
      const blob = await canvasToPng(canvas)
      const file = new File([blob], screenshotName(), { type: 'image/png' })
      return { file, width, height }
    }
    catch {
      throw new Error('failed' satisfies ScreenCaptureError)
    }
    finally {
      stream.getTracks().forEach(track => track.stop())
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
