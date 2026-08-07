// Recording the dashboard to a video file, optionally with the webcam composited
// in as a rounded bubble.
//
// WHY THIS DOESN'T REUSE THE SCREENSHOT PATH
// Every widget lives in an opaque-origin `sandbox="allow-scripts"` iframe, so the
// host can't read its DOM. A screenshot works around that by asking each iframe to
// rasterize itself over the postMessage bridge and compositing the PNGs — which
// takes seconds for one frame. At 30fps that is not a pipeline, so video has to
// come from `getDisplayMedia`.
//
// That API was tried and removed here once before (see useScreenCapture's header):
// an "Entire Screen" pick at native resolution OOM-killed Chrome on Ubuntu. Three
// independent guards mean that surface can't come back:
//   1. `monitorTypeSurfaces: 'exclude'` takes whole screens out of the picker.
//   2. Region Capture crops the track to the dashboard element, so even a tab
//      capture is a fraction of the pixels — and the HUD, which sits outside that
//      element, is provably not in the file.
//   3. The track is clamped, and the compositor canvas is fixed at the clamped
//      size regardless of what the source does afterwards.
// Guard 1 and 2 are Chromium-only; guard 3 holds everywhere.
//
// THE INVARIANT THAT MATTERS MOST
// `teardown()` stops every track it ever opened, and runs on every exit path
// including a failure part-way through `start()`. A MediaStream left running keeps
// the camera light on, which users read — correctly — as an app watching them.
// Everything below is arranged so there is exactly one place that can leak, and
// it is covered by tests.

import {
  AUDIO_BITS_PER_SECOND,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_MS,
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
import { classifyCameraError } from '~/composables/native/useCamera'

export type RecorderState = 'idle' | 'starting' | 'recording' | 'paused' | 'finalizing' | 'reviewing'

export type RecorderError =
  | 'unsupported'
  | 'cancelled'
  | 'denied'
  | 'noCodec'
  | 'failed'

export interface RecordingResult {
  file: File
  objectUrl: string
  /** Milliseconds we MEASURED. Never trust `video.duration` — see needsDurationFix. */
  durationMs: number
  bytes: number
  /** True when the preview element needs the seek nudge before it can scrub. */
  needsDurationFix: boolean
}

// ---------------------------------------------------------------------------
// Module-level state. One recorder per document: the toolbar button, the HUD and
// the review overlay all call useScreenRecorder() from their own setup and must
// see the same machine (the same reason useScreenCapture's pending promise is
// module-scoped and useWidgetCapture's registry is a module Map).
// ---------------------------------------------------------------------------

const state = ref<RecorderState>('idle')
const elapsedMs = ref(0)
const bytes = ref(0)
const result = ref<RecordingResult | null>(null)
const cameraLive = ref(false)
const micEnabled = ref(true)
const tabAudioEnabled = ref(true)
const bubbleCorner = ref<BubbleCorner>('bottom-right')
const bubbleSize = ref<BubbleSize>('md')
/** True when Region Capture cropped the track — the HUD is then outside the frame. */
const cropped = ref(false)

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
let frameHandle = 0
let frameTimer: ReturnType<typeof setInterval> | null = null
let usingVideoFrameCallback = false

let profile: RecordingProfile | null = null
let startedAt = 0
let accumulatedMs = 0
let tickTimer: ReturnType<typeof setInterval> | null = null
let warned: RecordingLimit | null = null
let stopping = false
let onStopped: ((blob: Blob) => void) | null = null
let unloadGuard: ((e: BeforeUnloadEvent) => void) | null = null
let heldWakeLock = false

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

function stopDrawLoop() {
  if (frameHandle && displayVideo?.cancelVideoFrameCallback && usingVideoFrameCallback) {
    displayVideo.cancelVideoFrameCallback(frameHandle)
  } else if (frameHandle) {
    cancelAnimationFrame(frameHandle)
  }
  frameHandle = 0
  usingVideoFrameCallback = false
  if (frameTimer) {
    clearInterval(frameTimer)
    frameTimer = null
  }
}

function detachVideo(el: HTMLVideoElement | null) {
  if (!el) return
  try {
    el.pause()
  } catch {
    // Detached elements can throw on pause in some engines.
  }
  el.srcObject = null
}

/**
 * Release everything. Idempotent, and safe to call from a half-built `start()` —
 * every handle is null-checked and nulled, so a second call is a no-op.
 */
function teardown() {
  stopDrawLoop()

  stopStream(displayStream)
  stopStream(cameraStream)
  stopStream(micStream)
  displayStream = null
  cameraStream = null
  micStream = null

  detachVideo(displayVideo)
  detachVideo(cameraVideo)
  displayVideo = null
  cameraVideo = null
  canvas = null
  ctx = null

  micGain = null
  tabGain = null
  mixDestination = null
  if (audioCtx) {
    void audioCtx.close().catch(() => {})
    audioCtx = null
  }

  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }

  if (unloadGuard) {
    window.removeEventListener('beforeunload', unloadGuard)
    unloadGuard = null
  }

  if (heldWakeLock) {
    const { keepAwake, release } = useWakeLock()
    // Only drop the sentinel if the USER isn't independently holding it — the
    // recorder must not silently cancel their "keep awake" preference.
    if (!keepAwake.value) void release()
    heldWakeLock = false
  }

  recorder = null
  profile = null
  cameraLive.value = false
  cropped.value = false
  stopping = false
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

function attachStream(stream: MediaStream): HTMLVideoElement {
  const el = document.createElement('video')
  el.srcObject = stream
  el.muted = true
  el.playsInline = true
  el.autoplay = true
  // iOS refuses to play an inline video without both of these, and a stalled
  // element produces a frozen first frame for the whole recording.
  el.setAttribute('playsinline', 'true')
  el.setAttribute('muted', 'true')
  void el.play().catch(() => {})
  return el
}

function drawFrame() {
  if (!ctx || !canvas) return
  const w = canvas.width
  const h = canvas.height

  ctx.fillStyle = pageBackground()
  ctx.fillRect(0, 0, w, h)

  if (displayVideo?.videoWidth) {
    // `contain`, not `cover`: a mid-recording resize letterboxes rather than
    // cropping the user's content or forcing a canvas resize the encoder hates.
    const fit = containRect(displayVideo.videoWidth, displayVideo.videoHeight, w, h)
    ctx.drawImage(displayVideo, fit.x, fit.y, fit.width, fit.height)
  }

  if (cameraLive.value && cameraVideo?.videoWidth) {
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
    ctx.beginPath()
    ctx.arc(place.cx, place.cy, place.radius, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'
    ctx.lineWidth = Math.max(2, place.radius * 0.03)
    ctx.stroke()
  }
}

/**
 * Drive the compositor. `requestVideoFrameCallback` is preferred because it fires
 * once per DECODED source frame — it tracks the capture, not the display refresh,
 * so the output stays aligned even when the two disagree. rAF is the fallback,
 * and a timer is the last resort for engines with neither.
 */
function startDrawLoop() {
  const video = displayVideo
  if (!video) return

  if (typeof video.requestVideoFrameCallback === 'function') {
    usingVideoFrameCallback = true
    const step = () => {
      drawFrame()
      if (displayVideo?.requestVideoFrameCallback && state.value !== 'idle') {
        frameHandle = displayVideo.requestVideoFrameCallback(step)
      }
    }
    frameHandle = video.requestVideoFrameCallback(step)
    return
  }

  if (typeof requestAnimationFrame === 'function') {
    const step = () => {
      drawFrame()
      if (state.value !== 'idle') frameHandle = requestAnimationFrame(step)
    }
    frameHandle = requestAnimationFrame(step)
    return
  }

  frameTimer = setInterval(drawFrame, Math.round(1000 / (profile?.frameRate ?? 30)))
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

/**
 * Mix whatever audio sources exist into one track. Muting a source sets its gain
 * to zero rather than removing the track: dropping a track mid-recording leaves a
 * hole in the timeline that most players resolve by desynchronising the rest.
 */
function buildAudioTrack(tabAudio: MediaStreamTrack | null, mic: MediaStreamTrack | null): MediaStreamTrack | null {
  if (!tabAudio && !mic) return null
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) {
    // No WebAudio: fall back to whichever single source exists. Two sources
    // without a mixer is not representable, so the mic wins (it's the narration).
    return mic ?? tabAudio
  }

  audioCtx = new Ctor()
  // Autoplay policy suspends a context created outside a gesture; start() runs
  // inside the click, so this resolves immediately there.
  void audioCtx.resume().catch(() => {})
  mixDestination = audioCtx.createMediaStreamDestination()

  if (tabAudio) {
    tabGain = audioCtx.createGain()
    tabGain.gain.value = tabAudioEnabled.value ? 1 : 0
    audioCtx.createMediaStreamSource(new MediaStream([tabAudio])).connect(tabGain)
    tabGain.connect(mixDestination)
  }
  if (mic) {
    micGain = audioCtx.createGain()
    micGain.gain.value = micEnabled.value ? 1 : 0
    audioCtx.createMediaStreamSource(new MediaStream([mic])).connect(micGain)
    micGain.connect(mixDestination)
  }

  return mixDestination.stream.getAudioTracks()[0] ?? null
}

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

function discardResult() {
  if (result.value) URL.revokeObjectURL(result.value.objectUrl)
  result.value = null
}

export function useScreenRecorder() {
  const { isSupported } = useNativeCapabilities()

  const supported = computed(() => isSupported('displayCapture'))
  const recording = computed(() => state.value === 'recording' || state.value === 'paused')
  const busy = computed(() => state.value === 'starting' || state.value === 'finalizing')

  /** Camera/mic can be flipped mid-recording; the pre-flight toggles persist. */
  const cameraRequested = usePersistedBooleanState('nexow-recorder-camera', false)
  const micRequested = usePersistedBooleanState('nexow-recorder-mic', true)
  const tabAudioRequested = usePersistedBooleanState('nexow-recorder-tab-audio', true)

  function tick() {
    if (state.value !== 'recording') return
    elapsedMs.value = accumulatedMs + (Date.now() - startedAt)

    const hit = reachedLimit(elapsedMs.value, bytes.value)
    if (hit) {
      notify({
        level: 'warn',
        title: t('capture.errors.limitReached'),
        source: 'capture',
        record: false
      })
      void stop()
      return
    }
    const near = nearingLimit(elapsedMs.value, bytes.value)
    if (near && warned !== near) {
      warned = near
      notify({
        level: 'info',
        title: near === 'duration'
          ? t('capture.errors.limitNearDuration')
          : t('capture.errors.limitNearSize'),
        source: 'capture',
        record: false
      })
    }
  }

  // `t` is resolved lazily inside the composable so the module-level helpers
  // above stay callable from teardown paths that have no component context.
  const { t } = useI18n({ useScope: 'global' })

  /** Ask for the screen. Returns null when the user cancelled. */
  async function requestDisplay(withAudio: boolean): Promise<MediaStream | null> {
    const controller = typeof CaptureController === 'function' ? new CaptureController() : undefined
    try {
      controller?.setFocusBehavior('no-focus-change')
    } catch {
      // Chromium throws if the behavior is set after capture starts; harmless here.
    }

    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 } },
      audio: withAudio,
      preferCurrentTab: true,
      // The guard that closes the old OOM: whole screens are never offered.
      monitorTypeSurfaces: 'exclude',
      selfBrowserSurface: 'include',
      // A surface switch mid-recording changes the source resolution under a
      // canvas we have deliberately fixed. Not worth supporting.
      surfaceSwitching: 'exclude',
      systemAudio: 'include',
      ...(controller ? { controller } : {})
    })
  }

  /** Crop the track to the dashboard element where Region Capture exists. */
  async function applyRegionCapture(track: MediaStreamTrack) {
    if (typeof CropTarget === 'undefined' || typeof CropTarget.fromElement !== 'function') return
    if (typeof track.cropTo !== 'function') return
    const el = document.querySelector<HTMLElement>('[data-nexow-dashboard-canvas]')
    if (!el) return
    try {
      await track.cropTo(await CropTarget.fromElement(el))
      cropped.value = true
    } catch {
      // The element went away, or this is a non-self capture. Record uncropped.
      cropped.value = false
    }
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
   * Start recording. Resolves once the recorder is running; the finished file
   * arrives on `result` when it stops.
   */
  async function start(): Promise<void> {
    if (state.value !== 'idle') return
    if (!import.meta.client || !supported.value) {
      notify({ level: 'error', title: t('capture.errors.unsupported'), source: 'capture' })
      return
    }

    const mime = pickRecorderMime()
    if (!mime) {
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
    recordedMime = mime

    try {
      const wantTabAudio = tabAudioRequested.value
      const stream = await requestDisplay(wantTabAudio)
      if (!stream) throw new Error('cancelled')
      displayStream = stream

      const displayTrack = stream.getVideoTracks()[0]
      if (!displayTrack) throw new Error('failed')

      await applyRegionCapture(displayTrack)

      profile = profileForSurface(displayTrack.getSettings().displaySurface)
      try {
        await displayTrack.applyConstraints({
          width: { max: profile.width },
          height: { max: profile.height },
          frameRate: { max: profile.frameRate }
        })
      } catch {
        // Some engines reject constraints on a display track. The fixed-size
        // canvas below still bounds what we encode.
      }

      // Stopping from the browser's own "Stop sharing" bar is the most common way
      // a screen recording ends. Missing this loses the whole take.
      displayTrack.addEventListener('ended', () => {
        if (state.value === 'recording' || state.value === 'paused') void stop()
      })

      micStream = micRequested.value ? await openMic() : null
      cameraStream = cameraRequested.value ? await openCamera() : null
      cameraLive.value = !!cameraStream

      const tabAudioTrack = stream.getAudioTracks()[0] ?? null
      const micTrack = micStream?.getAudioTracks()[0] ?? null
      const audioTrack = buildAudioTrack(tabAudioTrack, micTrack)

      let videoTrack = displayTrack
      if (cameraStream) {
        // Only composite when there is something to composite. Without a camera
        // the display track is recorded as-is: no canvas, no draw loop, no
        // re-encode, and no chance of the loop stalling.
        const settings = displayTrack.getSettings()
        const srcW = settings.width ?? profile.width
        const srcH = settings.height ?? profile.height
        const fit = containRect(srcW, srcH, profile.width, profile.height)
        canvas = document.createElement('canvas')
        canvas.width = Math.max(2, Math.round(fit.width))
        canvas.height = Math.max(2, Math.round(fit.height))
        ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('failed')

        displayVideo = attachStream(new MediaStream([displayTrack]))
        cameraVideo = attachStream(cameraStream)
        startDrawLoop()
        const composited = canvas.captureStream(profile.frameRate).getVideoTracks()[0]
        if (!composited) throw new Error('failed')
        videoTrack = composited
      }

      const recordedStream = new MediaStream(audioTrack ? [videoTrack, audioTrack] : [videoTrack])
      recorder = new MediaRecorder(recordedStream, {
        mimeType: mime,
        videoBitsPerSecond: profile.videoBitsPerSecond,
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND
      })

      recorder.ondataavailable = (e) => {
        if (!e.data || !e.data.size) return
        chunks.push(e.data)
        bytes.value += e.data.size
        if (bytes.value >= MAX_RECORDING_BYTES && state.value === 'recording') void stop()
      }
      recorder.onerror = () => {
        // Keep whatever was captured rather than throwing the take away.
        if (state.value === 'recording' || state.value === 'paused') void stop()
      }
      recorder.onstop = () => {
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

      const wakeLock = useWakeLock()
      if (!wakeLock.keepAwake.value) {
        heldWakeLock = true
        void wakeLock.acquire()
      }

      // A 1s timeslice keeps `bytes` live for the HUD and the size cap, and means
      // a crash costs at most a second rather than the whole recording.
      recorder.start(1000)
      startedAt = Date.now()
      state.value = 'recording'
      tickTimer = setInterval(tick, 250)
      playHaptic('pick')
    } catch (e) {
      teardown()
      state.value = 'idle'
      const name = e instanceof DOMException ? e.name : ''
      const cancelled = name === 'NotAllowedError' || name === 'AbortError'
        || (e instanceof Error && e.message === 'cancelled')
      if (!cancelled) {
        notify({ level: 'error', title: t('capture.errors.failed'), source: 'capture' })
      }
    }
  }

  /** Stop and finalize. Safe to call from any state and from several paths at once. */
  async function stop(): Promise<void> {
    if (stopping) return
    if (state.value !== 'recording' && state.value !== 'paused') return
    stopping = true
    state.value = 'finalizing'

    if (state.value === 'finalizing' && tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    const durationMs = accumulatedMs + (startedAt ? Date.now() - startedAt : 0)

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

  /** Live mic mute. Gain, not track removal — see buildAudioTrack. */
  function toggleMic() {
    micEnabled.value = !micEnabled.value
    if (micGain) micGain.gain.value = micEnabled.value ? 1 : 0
  }

  function toggleTabAudio() {
    tabAudioEnabled.value = !tabAudioEnabled.value
    if (tabGain) tabGain.gain.value = tabAudioEnabled.value ? 1 : 0
  }

  /** Turn the bubble on/off mid-recording. Only meaningful while compositing. */
  function toggleCamera() {
    if (!canvas) return
    cameraLive.value = !cameraLive.value && !!cameraStream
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
  }

  async function save(): Promise<SaveOutcome> {
    const current = result.value
    if (!current) return 'failed'
    const { saveFile } = useFilePicker()
    return saveFile(current.file, {
      suggestedName: current.file.name,
      mimeType: current.file.type,
      extensions: [`.${extensionForMime(current.file.type)}`],
      pickerId: 'nexow-recordings'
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
    micEnabled,
    tabAudioEnabled,
    bubbleCorner,
    bubbleSize,
    cropped,
    cameraRequested,
    micRequested,
    tabAudioRequested,
    maxMs: MAX_RECORDING_MS,
    maxBytes: MAX_RECORDING_BYTES,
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
