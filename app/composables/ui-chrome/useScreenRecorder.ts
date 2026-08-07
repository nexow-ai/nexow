// Recording the dashboard to a video file, optionally with the webcam composited
// in as a rounded bubble.
//
// WHY THIS CAN'T REUSE THE SCREENSHOT PATH
// Every widget lives in an opaque-origin `sandbox="allow-scripts"` iframe, so the
// host can't read its DOM. A screenshot works around that by asking each iframe to
// rasterize itself over the postMessage bridge and compositing the PNGs — which
// takes seconds for a single frame. At 30fps that isn't a pipeline, so video has
// to come from `getDisplayMedia`.
//
// That API was tried and removed here once (see useScreenCapture's header): an
// "Entire Screen" pick at native resolution OOM-killed Chrome on Ubuntu. The guard
// that actually closes that door is `monitorTypeSurfaces: 'exclude'`, which takes
// whole screens out of the picker — NOT `preferCurrentTab`, which only makes the
// current tab the prominent choice and leaves Screens selectable on most Chrome
// versions. Firefox and Safari ignore both hints, so a whole-screen surface there
// drops to the 720p rung and is letterboxed into a fixed-size canvas.
//
// FOUR DECISIONS THAT LOOK LIKE OVER-ENGINEERING AND AREN'T
//
//  1. The screen is always requested FIRST. getDisplayMedia needs transient user
//     activation; awaiting a camera or microphone prompt first burns it and the
//     call throws InvalidStateError. It also means a cancelled picker never leaves
//     a camera light on for a recording that never started.
//  2. Every recording goes through the canvas, even with no camera bubble. A tab
//     capture's resolution follows the viewport, so one window resize mid-take
//     renegotiates the track — and recorded files containing a resolution change
//     are broken across browsers (H.264 especially). Compositing to a canvas sized
//     once at the start is what makes the output a single, fixed encode.
//  3. Frames are pushed with `captureStream(0)` + `requestFrame()`, clocked by a
//     Worker. rAF is throttled to ~1Hz in a hidden tab while the AudioContext is
//     not, which yields a frozen picture over continuing narration.
//  4. The extension and Blob type come from `recorder.mimeType` AFTER
//     construction, never from the string we asked for. isTypeSupported saying yes
//     doesn't guarantee the recorder used it, and the Community upload derives the
//     stored object's extension from the file name.
//
// THE INVARIANT THAT MATTERS MOST
// `teardown()` stops every track it ever opened and runs on every exit path,
// including a failure part-way through `start()`. A MediaStream left running keeps
// the camera light on, which users read — correctly — as an app watching them.

import {
  AUDIO_BITS_PER_SECOND,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_MS,
  encodeSize,
  nearingLimit,
  profileForSurface,
  reachedLimit,
  type RecordingLimit,
  type RecordingProfile
} from '~/capture/recorderLimits'
import {
  extensionForMime,
  needsDurationFix,
  pickRecorderMime,
  recordingFileName
} from '~/capture/recorderCodecs'
import {
  bubblePlacement,
  cameraSourceRect,
  containRect,
  nextCorner,
  type BubbleCorner,
  type BubbleSize
} from '~/capture/pipLayout'
import { startFrameTicker, type FrameTicker } from '~/capture/frameTicker'
import { classifyDisplayCaptureError, isSilentCaptureError } from '~/capture/captureErrors'
import { classifyCameraError } from '~/composables/native/useCamera'
import type { SaveOutcome } from '~/composables/native/useFilePicker'
import { playHaptic } from '~/native/haptics'
import { notify } from '~/utils/notify'

export type RecorderState = 'idle' | 'starting' | 'recording' | 'paused' | 'finalizing' | 'reviewing'

export interface RecordingResult {
  file: File
  objectUrl: string
  /** Milliseconds we MEASURED. Never trust `video.duration` — see needsDurationFix. */
  durationMs: number
  bytes: number
  /** True when the preview element needs a seek nudge before it can scrub. */
  needsDurationFix: boolean
}

const WAKE_LOCK_TAG = 'screen-recording'

// ---------------------------------------------------------------------------
// Module-level state. One recorder per document: the toolbar button, the HUD and
// the review overlay each call useScreenRecorder() from their own setup and must
// see the same machine — the same reason useScreenCapture's pending promise is
// module-scoped. A per-call `let` here would produce a stop button that can't stop
// anything.
// ---------------------------------------------------------------------------

const state = ref<RecorderState>('idle')
const elapsedMs = ref(0)
const bytes = ref(0)
const result = ref<RecordingResult | null>(null)
const cameraLive = ref(false)
/** A camera stream exists. Distinct from `cameraLive`, which is whether the bubble
 *  is currently drawn — the HUD must not offer a toggle for a denied camera. */
const cameraAvailable = ref(false)
const micEnabled = ref(true)
const tabAudioEnabled = ref(true)
/** False when the chosen surface simply had no audio to give (a tab the user
 *  didn't tick "share audio" for, or Firefox/Safari, which ignore the request). */
const tabAudioAvailable = ref(false)
const micAvailable = ref(false)
const bubbleCorner = ref<BubbleCorner>('bottom-right')
const bubbleSize = ref<BubbleSize>('md')
/** True when Region Capture cropped the track — the HUD is then outside the frame. */
const cropped = ref(false)
/** Set if the tab was ever hidden mid-recording, so the review can say so. */
const wasHidden = ref(false)

// Live handles. Not reactive: these are devices, not view state.
let displayStream: MediaStream | null = null
let cameraStream: MediaStream | null = null
let micStream: MediaStream | null = null
let recorder: MediaRecorder | null = null
let chunks: Blob[] = []
let recordedMime = ''

let audioCtx: AudioContext | null = null
let micGain: GainNode | null = null
let tabGain: GainNode | null = null
let mixDestination: MediaStreamAudioDestinationNode | null = null

let canvas: HTMLCanvasElement | null = null
let ctx: CanvasRenderingContext2D | null = null
let displayVideo: HTMLVideoElement | null = null
let cameraVideo: HTMLVideoElement | null = null
let captureTrack: MediaStreamTrack | null = null
let ticker: FrameTicker | null = null

let profile: RecordingProfile | null = null
let startedAt = 0
let accumulatedMs = 0
let tickTimer: ReturnType<typeof setInterval> | null = null
let warned: RecordingLimit | null = null
let stopping = false
let onStopped: ((blob: Blob) => void) | null = null
let unloadGuard: ((e: BeforeUnloadEvent) => void) | null = null
let visibilityGuard: (() => void) | null = null
let stopScreenWatch: (() => void) | null = null
let heldWakeLock = false

// Captured while the composable runs in setup, because teardown() is reached from
// places that have no component instance for a composable call to resolve against:
// a track's `ended` event, a cap being hit on a timer, and the account switch in
// rehydrateWorkspace.
let wakeLock: ReturnType<typeof useWakeLock> | null = null

// ---------------------------------------------------------------------------
// Teardown — the one place devices are released.
// ---------------------------------------------------------------------------

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop()
    } catch {
      // Already ended; stopping twice is not an error worth surfacing.
    }
  })
}

function removeVideo(el: HTMLVideoElement | null) {
  if (!el) return
  try {
    el.pause()
  } catch {
    // Some engines throw when pausing an element mid-teardown.
  }
  el.srcObject = null
  el.remove()
}

/**
 * Release everything. Idempotent, and safe to call from a half-built `start()` —
 * every handle is null-checked and nulled, so a second call is a no-op.
 */
function teardown() {
  ticker?.stop()
  ticker = null

  stopStream(displayStream)
  stopStream(cameraStream)
  stopStream(micStream)
  displayStream = null
  cameraStream = null
  micStream = null

  try {
    captureTrack?.stop()
  } catch {
    // Already ended.
  }
  captureTrack = null

  removeVideo(displayVideo)
  removeVideo(cameraVideo)
  displayVideo = null
  cameraVideo = null
  canvas = null
  ctx = null

  micGain = null
  tabGain = null
  mixDestination = null
  if (audioCtx) {
    // An open context keeps the audio device alive and the tab's "playing audio"
    // indicator lit long after the recording ended.
    void audioCtx.close().catch(() => {})
    audioCtx = null
  }

  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }

  if (unloadGuard) {
    window.removeEventListener('beforeunload', unloadGuard)
    // `pagehide` covers bfcache and installed-PWA teardown, where `beforeunload`
    // is unreliable or skipped entirely.
    window.removeEventListener('pagehide', unloadGuard as unknown as EventListener)
    unloadGuard = null
  }
  if (visibilityGuard) {
    document.removeEventListener('visibilitychange', visibilityGuard)
    visibilityGuard = null
  }
  stopScreenWatch?.()
  stopScreenWatch = null

  if (heldWakeLock) {
    wakeLock?.releaseHold(WAKE_LOCK_TAG)
    heldWakeLock = false
  }

  recorder = null
  profile = null
  cameraLive.value = false
  cameraAvailable.value = false
  cropped.value = false
  tabAudioAvailable.value = false
  micAvailable.value = false
  stopping = false
}

function discardResult() {
  if (result.value) URL.revokeObjectURL(result.value.objectUrl)
  result.value = null
}

/** Called on account switch: kill a live recording without surfacing a result. */
export function abortScreenRecording() {
  if (state.value === 'idle') return
  onStopped = null
  try {
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  } catch {
    // Already inactive.
  }
  chunks = []
  teardown()
  discardResult()
  state.value = 'idle'
  elapsedMs.value = 0
  bytes.value = 0
  wasHidden.value = false
}

/** Test hook: return the module to a pristine state between cases. */
export function __resetScreenRecorderForTests() {
  abortScreenRecording()
  warned = null
  micEnabled.value = true
  tabAudioEnabled.value = true
  bubbleCorner.value = 'bottom-right'
  bubbleSize.value = 'md'
}

// ---------------------------------------------------------------------------
// Compositor
// ---------------------------------------------------------------------------

/** The page's opaque background, so letterbox bars aren't transparent-black. */
function pageBackground(): string {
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
function attachStream(stream: MediaStream): HTMLVideoElement {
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
function waitForFrame(el: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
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

function drawFrame() {
  if (!ctx || !canvas) return
  const w = canvas.width
  const h = canvas.height

  // Repaint the background every frame: after a source resize the letterbox bars
  // would otherwise keep showing the previous frame's pixels.
  ctx.fillStyle = pageBackground()
  ctx.fillRect(0, 0, w, h)

  if (displayVideo?.videoWidth) {
    // `contain`, not full-bleed: the source is whatever shape the user's window
    // is, and stretching it into a fixed canvas distorts the whole recording.
    const fit = containRect(displayVideo.videoWidth, displayVideo.videoHeight, w, h)
    ctx.drawImage(displayVideo, fit.x, fit.y, fit.width, fit.height)
  }

  if (cameraLive.value && cameraVideo?.videoWidth) {
    // Centre-crop to a square first — webcams hand back 4:3 or 16:9, and drawing
    // that into a circular clip squashes faces.
    const src = cameraSourceRect(cameraVideo.videoWidth, cameraVideo.videoHeight)
    const place = bubblePlacement(w, h, bubbleCorner.value, bubbleSize.value)
    ctx.save()
    ctx.beginPath()
    ctx.arc(place.cx, place.cy, place.radius, 0, Math.PI * 2)
    ctx.closePath()
    ctx.clip()
    ctx.drawImage(
      cameraVideo,
      src.x, src.y, src.width, src.height,
      place.rect.x, place.rect.y, place.rect.width, place.rect.height
    )
    ctx.restore()
    // A stroked ring, not a shadow: `shadowBlur` per frame at 1080p is expensive
    // enough to cost frames.
    ctx.beginPath()
    ctx.arc(place.cx, place.cy, place.radius, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255,255,255,0.78)'
    ctx.lineWidth = Math.max(2, place.radius * 0.04)
    ctx.stroke()
  }
}

/** Draw, then hand exactly that frame to the capture track. */
function renderTick() {
  if (state.value !== 'recording') return
  drawFrame()
  const track = captureTrack as (MediaStreamTrack & { requestFrame?: () => void }) | null
  track?.requestFrame?.()
}

export function useScreenRecorder() {
  const { isSupported } = useNativeCapabilities()
  const { t } = useI18n({ useScope: 'global' })
  // Both are resolved HERE, in setup, and used from click handlers and event
  // listeners later — see the note on `wakeLock` above.
  wakeLock = useWakeLock()
  const { saveFile } = useFilePicker()
  const { activeDashboard } = useDashboards()

  const supported = computed(() => isSupported('displayCapture'))
  const recording = computed(() => state.value === 'recording' || state.value === 'paused')
  const busy = computed(() => state.value === 'starting' || state.value === 'finalizing')

  /** Pre-flight choices. Persisted like every other toolbar preference. */
  // On by default: the bubble is the point of recording a walkthrough rather than
  // taking a screenshot. Denial degrades to screen-only, and the choice persists,
  // so anyone who turns it off keeps it off.
  const cameraRequested = usePersistedBooleanState('nexow-recorder-camera', true)
  const micRequested = usePersistedBooleanState('nexow-recorder-mic', true)
  const tabAudioRequested = usePersistedBooleanState('nexow-recorder-tab-audio', true)

  function tick() {
    if (state.value !== 'recording') return
    elapsedMs.value = accumulatedMs + (Date.now() - startedAt)

    if (reachedLimit(elapsedMs.value, bytes.value)) {
      notify({ level: 'warn', title: t('capture.errors.limitReached'), source: 'capture', record: false })
      void stop()
      return
    }
    const near = nearingLimit(elapsedMs.value, bytes.value)
    if (near && warned !== near) {
      warned = near
      notify({
        level: 'info',
        title: near === 'duration' ? t('capture.errors.limitNearDuration') : t('capture.errors.limitNearSize'),
        source: 'capture',
        record: false
      })
    }
  }

  /** Ask for the screen. Must be the first await after the click — see the header. */
  function requestDisplay(withAudio: boolean): Promise<MediaStream> {
    let controller: CaptureController | undefined
    if (typeof CaptureController === 'function') {
      controller = new CaptureController()
      try {
        controller.setFocusBehavior('no-focus-change')
      } catch {
        // Only settable before capture starts on some builds; harmless.
      }
    }

    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 } },
      audio: withAudio,
      preferCurrentTab: true,
      // The guard that closes the old OOM: whole screens never reach the picker.
      // Deliberately NOT paired with a `displaySurface: 'monitor'` constraint —
      // the spec makes that combination a TypeError.
      monitorTypeSurfaces: 'exclude',
      // Required, not optional: Chrome defaults this to 'exclude', which would
      // hide the very tab we want to record.
      selfBrowserSurface: 'include',
      // A surface switch mid-recording changes the source under a canvas we have
      // deliberately fixed.
      surfaceSwitching: 'exclude',
      systemAudio: 'include',
      ...(controller ? { controller } : {})
    })
  }

  /**
   * Crop the track to the ACTIVE dashboard element, where Region Capture exists.
   *
   * The id in the selector is load-bearing, not decoration. WorkspacePane mounts
   * every screen at once in one horizontally-translated strip, so several
   * `[data-nexow-dashboard-canvas]` elements are in the DOM simultaneously and all
   * but one sit outside the viewport. A bare attribute selector picks the first,
   * which is usually NOT the visible screen — and cropping to a region that is
   * never rendered records a uniformly grey video with no error anywhere. This is
   * exactly why useScreenCapture's own `findDashboardCanvas` keys on the id too.
   */
  function activeDashboardCanvas(): HTMLElement | null {
    const id = activeDashboard.value?.id
    if (!id) return null
    return document.querySelector<HTMLElement>(
      `[data-nexow-dashboard-canvas][data-dashboard-id="${CSS.escape(id)}"]`
    )
  }

  /** A crop region only produces pixels if it is actually on screen and non-empty. */
  function isCroppable(el: HTMLElement): boolean {
    const r = el.getBoundingClientRect()
    if (r.width < 16 || r.height < 16) return false
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
  }

  async function applyRegionCapture(track: MediaStreamTrack) {
    if (typeof CropTarget === 'undefined' || typeof CropTarget?.fromElement !== 'function') return
    if (typeof track.cropTo !== 'function') return
    const el = activeDashboardCanvas()
    // Refusing to crop costs the user a bit of app chrome in the frame. Cropping
    // to the wrong element costs them the entire recording, so when in doubt,
    // don't.
    if (!el || !isCroppable(el)) return
    try {
      await track.cropTo(await CropTarget.fromElement(el))
      cropped.value = true
    } catch {
      // Element gone, or this isn't a self-capture. Record uncropped.
      cropped.value = false
    }
  }

  /**
   * Switching screens mid-recording slides the cropped element out of the
   * viewport, and the rest of the take would come out grey. Dropping the crop is
   * the recoverable choice: the recording continues as a full-tab capture (with
   * the HUD in frame) instead of silently going blank.
   */
  function watchScreenChange(track: MediaStreamTrack) {
    const startedOn = activeDashboard.value?.id
    return watch(() => activeDashboard.value?.id, (id) => {
      if (!cropped.value || id === startedOn) return
      cropped.value = false
      void track.cropTo?.(null).catch(() => {})
    })
  }

  async function openCamera(): Promise<MediaStream | null> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false
      })
    } catch (e) {
      // A denied camera must NOT abort the recording — the screen is the point.
      const kind = classifyCameraError(e)
      notify({
        level: 'warn',
        title: kind === 'denied' ? t('capture.errors.cameraDenied') : t('capture.errors.cameraUnavailable'),
        source: 'capture',
        record: false
      })
      return null
    }
  }

  async function openMic(): Promise<MediaStream | null> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      })
    } catch {
      notify({ level: 'warn', title: t('capture.errors.micUnavailable'), source: 'capture', record: false })
      return null
    }
  }

  /**
   * Mix every audio source into one track.
   *
   * The mixer is not optional even with a single source: Chrome's MediaRecorder
   * records only the FIRST audio track of a stream, so mic + tab audio has to be
   * summed before it reaches the encoder. The destination track is created even
   * when silent, because tracks cannot be added to a stream after `start()` — but
   * a source CAN be connected to a live graph, which is what lets the microphone
   * be switched on two minutes into a take.
   */
  function buildAudioTrack(tabAudio: MediaStreamTrack | null, mic: MediaStreamTrack | null): MediaStreamTrack | null {
    const Ctor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return mic ?? tabAudio

    audioCtx = new Ctor()
    // Autoplay policy suspends a context created outside a gesture; start() runs
    // inside the click, so this resolves immediately.
    void audioCtx.resume().catch(() => {})
    mixDestination = audioCtx.createMediaStreamDestination()

    if (tabAudio) {
      tabGain = audioCtx.createGain()
      tabGain.gain.value = tabAudioEnabled.value ? 1 : 0
      audioCtx.createMediaStreamSource(new MediaStream([tabAudio])).connect(tabGain)
      tabGain.connect(mixDestination)
    }
    if (mic) connectMic(mic)

    return mixDestination.stream.getAudioTracks()[0] ?? null
  }

  function connectMic(track: MediaStreamTrack) {
    if (!audioCtx || !mixDestination) return
    micGain = audioCtx.createGain()
    micGain.gain.value = micEnabled.value ? 1 : 0
    audioCtx.createMediaStreamSource(new MediaStream([track])).connect(micGain)
    micGain.connect(mixDestination)
    micAvailable.value = true
  }

  /** Start recording. The finished file arrives on `result` when it stops. */
  async function start(): Promise<void> {
    // Guards a double-click on the toolbar button: a second concurrent
    // getDisplayMedia throws, but the first would already have opened devices.
    if (state.value !== 'idle') return
    if (!import.meta.client || !supported.value) {
      notify({ level: 'error', title: t('capture.errors.unsupported'), source: 'capture' })
      return
    }

    const requestedMime = pickRecorderMime()
    if (!requestedMime) {
      notify({ level: 'error', title: t('capture.errors.noCodec'), source: 'capture' })
      return
    }

    state.value = 'starting'
    discardResult()
    chunks = []
    bytes.value = 0
    elapsedMs.value = 0
    accumulatedMs = 0
    warned = null
    wasHidden.value = false

    try {
      // 1. The screen, FIRST — before any other await. See the header.
      const stream = await requestDisplay(tabAudioRequested.value)
      displayStream = stream

      const displayTrack = stream.getVideoTracks()[0]
      if (!displayTrack) throw new Error('no-video-track')

      await applyRegionCapture(displayTrack)
      stopScreenWatch = watchScreenChange(displayTrack)
      profile = profileForSurface(displayTrack.getSettings().displaySurface)

      // Stopping from the browser's own "Stop sharing" bar is the most common way
      // a screen recording ends. The MediaRecorder does NOT stop by itself here:
      // the mixed audio track keeps the recorded stream `active`, so without this
      // listener the take runs on as a frozen frame.
      displayTrack.addEventListener('ended', () => {
        if (state.value === 'recording' || state.value === 'paused') void stop()
      })

      // 2. Then the microphone, 3. then the camera. Activation is already spent.
      micStream = micRequested.value ? await openMic() : null
      cameraStream = cameraRequested.value ? await openCamera() : null
      cameraLive.value = !!cameraStream
      cameraAvailable.value = !!cameraStream

      // A device unplugged mid-take shouldn't wedge the compositor.
      cameraStream?.getVideoTracks()[0]?.addEventListener('ended', () => {
        cameraLive.value = false
        cameraAvailable.value = false
      })
      micStream?.getAudioTracks()[0]?.addEventListener('ended', () => { micAvailable.value = false })

      // Tab audio is a checkbox in the picker the user may not have ticked, and
      // Firefox/Safari drop the request silently. Report what we actually got.
      const tabAudioTrack = stream.getAudioTracks()[0] ?? null
      tabAudioAvailable.value = !!tabAudioTrack
      const micTrack = micStream?.getAudioTracks()[0] ?? null
      micAvailable.value = !!micTrack
      const audioTrack = buildAudioTrack(tabAudioTrack, micTrack)

      // Size the canvas from the element's real dimensions, once. `getSettings()`
      // can lag the first decoded frame, and a 0-wide canvas records nothing.
      displayVideo = attachStream(new MediaStream([displayTrack]))
      await waitForFrame(displayVideo)

      // A source that never reports dimensions is producing no frames at all, and
      // the compositor would happily record its background fill for ten minutes —
      // a uniformly grey video with no error raised anywhere. A bad crop region is
      // the way this actually happens, so drop the crop and give it one more go
      // before accepting that outcome.
      if (!displayVideo.videoWidth && cropped.value) {
        cropped.value = false
        await displayTrack.cropTo?.(null).catch(() => {})
        await waitForFrame(displayVideo)
      }
      if (!displayVideo.videoWidth) {
        notify({ level: 'warn', title: t('capture.errors.blankSource'), source: 'capture', record: false })
      }

      if (cameraStream) cameraVideo = attachStream(cameraStream)

      const size = encodeSize(displayVideo.videoWidth, displayVideo.videoHeight, profile)
      canvas = document.createElement('canvas')
      canvas.width = size.width
      canvas.height = size.height
      // Opaque + desynchronized: a real win when every frame overwrites the whole
      // surface with video.
      ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
      if (!ctx) throw new Error('canvas-unavailable')

      // `captureStream(0)` emits only what we hand it, so the encoder sees exactly
      // one frame per composited frame — no duplicates from a 60Hz display, no
      // gaps from a throttled clock. Engines without requestFrame fall back to
      // letting the canvas sample itself.
      const captureStream = canvas.captureStream(0)
      captureTrack = captureStream.getVideoTracks()[0] ?? null
      if (!captureTrack || typeof (captureTrack as { requestFrame?: unknown }).requestFrame !== 'function') {
        captureTrack?.stop()
        captureTrack = canvas.captureStream(profile.frameRate).getVideoTracks()[0] ?? null
      }
      if (!captureTrack) throw new Error('capture-stream-unavailable')

      // One frame before the recorder starts: a pushed-frame track with nothing in
      // it yet produces a file whose first moments are empty.
      drawFrame()

      const recordedStream = new MediaStream(audioTrack ? [captureTrack, audioTrack] : [captureTrack])
      recorder = new MediaRecorder(recordedStream, {
        mimeType: requestedMime,
        videoBitsPerSecond: profile.videoBitsPerSecond,
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND
      })
      // Authoritative: what the recorder chose, not what we asked for. The stored
      // object's extension is derived from the file name downstream.
      recordedMime = recorder.mimeType || requestedMime

      recorder.ondataavailable = (e) => {
        if (!e.data?.size) return
        chunks.push(e.data)
        bytes.value += e.data.size
        if (bytes.value >= MAX_RECORDING_BYTES && state.value === 'recording') void stop()
      }
      recorder.onerror = () => {
        // Keep what was captured rather than throwing the take away.
        if (state.value === 'recording' || state.value === 'paused') void stop()
      }
      recorder.onstop = () => {
        // Re-read the mime here, not just at construction: Chrome resolves it
        // lazily. Asking for bare `video/mp4` reports `video/mp4` up front and
        // `video/mp4;codecs=vp9,opus` by the time recording has started — so the
        // early value understates what is actually in the file. The container
        // (and therefore the extension) never changes, but the Blob's type is
        // what reaches `canShare({ files })` and the Storage upload's
        // contentType, and both deserve the truth.
        recordedMime = recorder?.mimeType || recordedMime
        // Built here, not after stop() returns: a final `dataavailable` fires
        // between the two.
        const blob = new Blob(chunks, { type: recordedMime })
        chunks = []
        onStopped?.(blob)
        onStopped = null
      }

      unloadGuard = (e: BeforeUnloadEvent) => {
        e.preventDefault()
        e.returnValue = ''
      }
      window.addEventListener('beforeunload', unloadGuard)
      window.addEventListener('pagehide', unloadGuard as unknown as EventListener)

      visibilityGuard = () => {
        if (document.visibilityState === 'hidden') wasHidden.value = true
      }
      document.addEventListener('visibilitychange', visibilityGuard)

      wakeLock?.requestHold(WAKE_LOCK_TAG)
      heldWakeLock = true

      // A 1s timeslice keeps `bytes` live for the HUD and the size guard, and caps
      // what a crash can cost at one second rather than the whole take.
      recorder.start(1000)
      startedAt = Date.now()
      state.value = 'recording'
      ticker = startFrameTicker(profile.frameRate, renderTick)
      tickTimer = setInterval(tick, 250)
      playHaptic('pick')
    } catch (e) {
      teardown()
      state.value = 'idle'
      const kind = classifyDisplayCaptureError(e)
      if (!isSilentCaptureError(kind)) {
        // invalidOptions / lostGesture are our bugs, not the user's — make them
        // findable rather than hiding behind a generic failure toast.
        if (kind === 'invalidOptions' || kind === 'lostGesture') console.error('[nexow] screen capture', kind, e)
        notify({ level: 'error', title: t('capture.errors.failed'), source: 'capture' })
      }
    }
  }

  /** Stop and finalize. Safe to call from any state and from several paths at once. */
  async function stop(): Promise<void> {
    if (stopping) return
    if (state.value !== 'recording' && state.value !== 'paused') return
    stopping = true

    const durationMs = accumulatedMs + (startedAt ? Date.now() - startedAt : 0)
    state.value = 'finalizing'
    ticker?.stop()
    ticker = null
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }

    const blob = await new Promise<Blob>((resolve) => {
      onStopped = resolve
      try {
        if (recorder && recorder.state !== 'inactive') recorder.stop()
        else resolve(new Blob(chunks, { type: recordedMime }))
      } catch {
        resolve(new Blob(chunks, { type: recordedMime }))
      }
    })

    const mime = recordedMime
    teardown()

    if (!blob.size) {
      state.value = 'idle'
      elapsedMs.value = 0
      bytes.value = 0
      notify({ level: 'error', title: t('capture.errors.empty'), source: 'capture' })
      return
    }

    const file = new File([blob], recordingFileName(mime, new Date()), { type: mime })
    result.value = {
      file,
      objectUrl: URL.createObjectURL(file),
      durationMs,
      bytes: blob.size,
      needsDurationFix: needsDurationFix(mime)
    }
    elapsedMs.value = durationMs
    bytes.value = blob.size
    state.value = 'reviewing'
    playHaptic('success')
  }

  function pause() {
    if (state.value !== 'recording' || !recorder) return
    try {
      recorder.pause()
    } catch {
      return
    }
    accumulatedMs += Date.now() - startedAt
    startedAt = 0
    // renderTick bails on any state but 'recording', so the ticker keeps running
    // harmlessly and resume needs no re-arming.
    state.value = 'paused'
  }

  function resume() {
    if (state.value !== 'paused' || !recorder) return
    try {
      recorder.resume()
    } catch {
      return
    }
    startedAt = Date.now()
    state.value = 'recording'
  }

  /** Live mic mute. Gain, not track removal: dropping a track mid-recording
   *  leaves a hole most players resolve by desyncing everything after it. */
  async function toggleMic() {
    micEnabled.value = !micEnabled.value
    if (micGain) {
      micGain.gain.value = micEnabled.value ? 1 : 0
      return
    }
    // Enabling a microphone that was never opened: the mixer graph is already
    // live, so a new source can simply be connected to it.
    if (micEnabled.value && recording.value && audioCtx && !micStream) {
      micStream = await openMic()
      const track = micStream?.getAudioTracks()[0]
      if (track) connectMic(track)
    }
  }

  function toggleTabAudio() {
    tabAudioEnabled.value = !tabAudioEnabled.value
    if (tabGain) tabGain.gain.value = tabAudioEnabled.value ? 1 : 0
  }

  /** Show/hide the bubble mid-recording. */
  function toggleCamera() {
    if (!cameraStream) return
    cameraLive.value = !cameraLive.value
  }

  function cycleCorner() {
    bubbleCorner.value = nextCorner(bubbleCorner.value)
  }

  /** Close the review overlay, releasing the blob. */
  function dismiss() {
    discardResult()
    state.value = 'idle'
    elapsedMs.value = 0
    bytes.value = 0
    wasHidden.value = false
  }

  async function save(): Promise<SaveOutcome> {
    const current = result.value
    if (!current) return 'failed'
    return saveFile(current.file, {
      suggestedName: current.file.name,
      mimeType: current.file.type,
      extensions: [`.${extensionForMime(current.file.type)}`],
      // Shared with screenshots so both remember the same folder.
      pickerId: 'nexow-captures'
    })
  }

  return {
    state,
    supported,
    recording,
    busy,
    elapsedMs,
    bytes,
    result,
    cameraLive,
    cameraAvailable,
    micEnabled,
    micAvailable,
    tabAudioEnabled,
    tabAudioAvailable,
    bubbleCorner,
    bubbleSize,
    cropped,
    wasHidden,
    cameraRequested,
    micRequested,
    tabAudioRequested,
    maxMs: MAX_RECORDING_MS,
    start,
    stop,
    pause,
    resume,
    toggleMic,
    toggleTabAudio,
    toggleCamera,
    cycleCorner,
    dismiss,
    save
  }
}
