// The recorder's browser plumbing (useScreenRecorder): the capability probe, the
// bubble position kept on this device, releasing streams and video elements, and
// painting a source into the compositor canvas. Stateless; the machine is there.
import { containRect, type BubbleCentre } from '~/capture/pipLayout'

const BUBBLE_CENTRE_KEY = 'nexow-recorder-bubble'

/**
 * Can this engine crop a capture track to one element?
 *
 * Chromium-only today. It is the difference between "record this widget" and
 * "record whatever surface the picker hands back", so the widget entry points
 * gate on it rather than degrading.
 */
export function regionCaptureSupported(): boolean {
  if (!import.meta.client) return false
  // `CropTarget` is the whole test. The other half of the API, `track.cropTo`,
  // can only be read off a live track — and the two shipped together, so probing
  // the prototype adds a way to answer "no" on a technicality without adding a
  // way to be right. `applyRegionCapture` re-checks the track it actually gets.
  return typeof CropTarget !== 'undefined' && typeof CropTarget?.fromElement === 'function'
}

/** Restore the last dragged bubble position on this device. */
export function readBubbleCentre(): BubbleCentre {
  if (!import.meta.client) return { x: 1, y: 1 }
  try {
    const raw = localStorage.getItem(BUBBLE_CENTRE_KEY)
    if (!raw) return { x: 1, y: 1 }
    const parsed = JSON.parse(raw) as { x?: unknown, y?: unknown }
    const x = Number(parsed.x)
    const y = Number(parsed.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 1, y: 1 }
    return { x, y }
  } catch {
    // Private mode, quota, or a hand-edited value: the default is fine.
    return { x: 1, y: 1 }
  }
}

export function writeBubbleCentre(centre: BubbleCentre) {
  if (!import.meta.client) return
  try {
    localStorage.setItem(BUBBLE_CENTRE_KEY, JSON.stringify(centre))
  } catch {
    // Losing the position is not worth surfacing.
  }
}

export function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop()
    } catch {
      // Already ended; stopping twice is not an error worth surfacing.
    }
  })
}

export function removeVideo(el: HTMLVideoElement | null) {
  if (!el) return
  try {
    el.pause()
  } catch {
    // Some engines throw when pausing an element mid-teardown.
  }
  el.srcObject = null
  el.remove()
}

/** The page's opaque background, so letterbox bars aren't transparent-black. */
export function pageBackground(): string {
  if (typeof document === 'undefined') return '#18181b'
  const bg = getComputedStyle(document.body).backgroundColor
  return !bg || bg === 'transparent' || /,\s*0\)$/.test(bg) ? '#18181b' : bg
}

/**
 * Attach a stream to a `<video>` the compositor can draw from.
 *
 * The element goes IN the document, 1px and transparent. Chrome does not reliably
 * decode into a fully detached element, and `display:none` / `visibility:hidden`
 * stop rendering outright — either way you get a canvas full of black frames that
 * only shows up once someone plays the file back.
 */
export function attachStream(stream: MediaStream): HTMLVideoElement {
  const el = document.createElement('video')
  el.srcObject = stream
  el.muted = true
  el.playsInline = true
  el.autoplay = true
  // iOS refuses to play an inline video without both attributes set, and a
  // stalled element freezes the whole recording on its first frame.
  el.setAttribute('playsinline', 'true')
  el.setAttribute('muted', 'true')
  el.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1'
  document.body.appendChild(el)
  void el.play().catch(() => {})
  return el
}

/** Resolve once the element reports real dimensions, or give up after `timeoutMs`. */
export function waitForFrame(el: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
  if (el.videoWidth > 0) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      el.removeEventListener('loadedmetadata', done)
      el.removeEventListener('resize', done)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    el.addEventListener('loadedmetadata', done)
    el.addEventListener('resize', done)
  })
}

/** Paint one frame of `video`, letterboxed on the page background. */
export function paintFrame(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, video: HTMLVideoElement | null) {
  const w = canvas.width
  const h = canvas.height

  // Repaint the background every frame: after a source resize the letterbox bars
  // would otherwise keep showing the previous frame's pixels.
  ctx.fillStyle = pageBackground()
  ctx.fillRect(0, 0, w, h)

  if (video?.videoWidth) {
    // `contain`, not full-bleed: the source is whatever shape the user's window
    // is, and stretching it into a fixed canvas distorts the whole recording.
    const fit = containRect(video.videoWidth, video.videoHeight, w, h)
    ctx.drawImage(video, fit.x, fit.y, fit.width, fit.height)
  }

  // NO camera bubble is drawn here, for any take.
  //
  // The bubble is a real DOM circle (components/capture/CameraBubble.vue) mounted
  // inside whatever the take crops to, and Region Capture includes anything
  // painted over its target — so it is already in `video`'s pixels.
  // Compositing a second copy here would show two circles, and only one of them
  // could be dragged. This used to be the only bubble, corner-pinned and
  // invisible until playback; see the git history if you need that back.
}
