// Recording a video file: the whole tab, the dashboard canvas, or one widget —
// optionally with the webcam alongside as a draggable circle.
//
// WHERE THE CAMERA BUBBLE LIVES
// Not here. It is a real DOM element (components/capture/CameraBubble.vue)
// mounted inside whatever the take crops to, because Region Capture includes
// anything painted OVER its target — so the circle is in the recorded pixels
// without the compositor touching it. That is what makes it draggable: a
// canvas-composited bubble (what this file used to do) can only ever be moved by
// buttons, and is invisible until playback.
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
// The `screen` scope deliberately lifts that exclusion, because "record my whole
// monitor" is a thing people legitimately want and refusing forever is not a
// design. What replaces the exclusion is a bound at BOTH ends: `MONITOR_CAPTURE_MAX`
// in the initial constraints, which Chrome's capturer honours by downscaling at the
// source, plus the 720p encode rung. Note the asymmetry that made the original
// comment necessary — `applyConstraints` AFTER the fact does not bound capture-side
// allocation, only the encode; constraints passed to getDisplayMedia do.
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
  MONITOR_CAPTURE_MAX,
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
import { withRepairedDuration } from '~/capture/mp4Duration'
import {
  BUBBLE_SIZES,
  bubbleDiameterFor,
  bubblePlacementAt,
  clampBubbleCentre,
  containRect,
  type BubbleCentre,
  type BubbleSize
} from '~/capture/pipLayout'
import { startFrameTicker, type FrameTicker } from '~/capture/frameTicker'
import { classifyDisplayCaptureError, isSilentCaptureError } from '~/capture/captureErrors'
import { classifyCameraError } from '~/composables/native/useCamera'
import type { SaveOutcome } from '~/composables/native/useFilePicker'
import { playHaptic } from '~/native/haptics'
import { notify } from '~/utils/notify'

export type RecorderState = 'idle' | 'starting' | 'recording' | 'paused' | 'finalizing' | 'reviewing'

/**
 * What this take is pointed at. Both kinds go through the SAME machine — the
 * recorder is one singleton per document — so this is the flag every
 * target-specific decision reads, rather than a second recorder.
 *
 * The widget kind is strict where the dashboard kind is forgiving: a dashboard
 * take that loses its crop degrades to a full-tab recording (still useful),
 * whereas a widget take that loses its crop is recording the wrong thing
 * entirely and is stopped instead.
 */
export type RecordTarget =
  | { kind: 'dashboard' }
  | { kind: 'widget', widgetId: string, title: string }

/**
 * How much of the picked surface a dashboard take keeps.
 *
 * `canvas` crops to the active screen — no app chrome, no header, no toolbar.
 * `tab` keeps everything the picker handed over, which is how you record panels,
 * settings, the marketplace, or a drag between two surfaces.
 * `screen` leaves the browser entirely: whole monitors, other apps, the desktop.
 *
 * The monitor rung is OPT-IN and unlocks the picker for itself, because an
 * "Entire Screen" pick at native resolution OOM-killed Chrome on Ubuntu once.
 * `monitorTypeSurfaces: 'exclude'` stays the default for the other two rungs, and
 * choosing this one swaps that guard for two bounds instead: a capture-side
 * `MONITOR_CAPTURE_MAX` constraint and the 720p encode rung `profileForSurface`
 * already returns for a monitor surface. Widget takes ignore scope entirely —
 * cropping to the widget IS the feature.
 */
export type RecordScope = 'canvas' | 'tab' | 'screen'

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
/** Device-local, like the toolbar's own position — not a synced preference. */
const BUBBLE_CENTRE_KEY = 'nexow-recorder-bubble'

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
/** A camera stream exists. Distinct from `cameraLive`, which is whether the
 *  bubble is currently shown. */
const cameraAvailable = ref(false)
/**
 * The browser refused the camera for this SITE, not just this attempt.
 *
 * Worth its own flag because it is the one camera failure with no prompt and no
 * recovery inside the app: the decision is remembered per origin, so retrying
 * fails identically until it is changed in browser settings. Anything offering a
 * "turn the camera on" affordance has to say that instead of trying again.
 */
const cameraBlocked = ref(false)
const micEnabled = ref(true)
const tabAudioEnabled = ref(true)
/** False when the chosen surface simply had no audio to give (a tab the user
 *  didn't tick "share audio" for, or Firefox/Safari, which ignore the request). */
const tabAudioAvailable = ref(false)
const micAvailable = ref(false)
const bubbleSize = ref<BubbleSize>('md')
/** What this take is recording. Reset to the dashboard by every teardown. */
const target = ref<RecordTarget>({ kind: 'dashboard' })
/**
 * The live camera stream the DOM bubble binds to.
 *
 * The compositor draws no bubble at all: the circle is a real element inside the
 * cropped region, and Region Capture includes whatever is painted over its
 * target, so it is already in the recorded pixels.
 */
const cameraStreamRef = shallowRef<MediaStream | null>(null)
/**
 * Normalized 0..1 centre of the draggable bubble. Widget takes only.
 *
 * `{1, 1}` is not a position anything renders at — every reader clamps first,
 * which pulls it to exactly the bottom-right inset. That keeps "the default
 * corner" defined in one place (`clampBubbleCentre`) instead of as a constant
 * here that would silently drift from the margin the compositor uses.
 */
const bubbleCentre = ref<BubbleCentre>({ x: 1, y: 1 })
/** True when Region Capture cropped the track — the HUD is then outside the frame. */
const cropped = ref(false)
/** Set if the tab was ever hidden mid-recording, so the review can say so. */
const wasHidden = ref(false)

/** Phase of the singleton, readable without running the recorder's setup.
 *  The camera widget watches it so a finished screen or window take can be
 *  filed into the roll. */
export function screenRecorderPhase() {
  return state
}

/** The finished take, same reason as `screenRecorderPhase`. */
export function screenRecorderResult() {
  return result
}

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
let captureTrack: MediaStreamTrack | null = null
let ticker: FrameTicker | null = null

let profile: RecordingProfile | null = null
let startedAt = 0
let accumulatedMs = 0
let tickTimer: ReturnType<typeof setInterval> | null = null
let warned: RecordingLimit | null = null
let stopping = false
let onStopped: ((blob: Blob) => void) | null = null
let stopTimer: ReturnType<typeof setTimeout> | null = null
/** Bumped by abort so an in-flight start() or stop() cannot resurrect a take. */
let captureEpoch = 0
/** The live `stop` from whichever recorder composable is mounted. */
let stopLive: (() => void) | null = null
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
function readBubbleCentre(): BubbleCentre {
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

function writeBubbleCentre(centre: BubbleCentre) {
  if (!import.meta.client) return
  try {
    localStorage.setItem(BUBBLE_CENTRE_KEY, JSON.stringify(centre))
  } catch {
    // Losing the position is not worth surfacing.
  }
}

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
  // Cleared before the DOM bubble can render another frame from a dead track.
  cameraStreamRef.value = null

  try {
    captureTrack?.stop()
  } catch {
    // Already ended.
  }
  captureTrack = null

  removeVideo(displayVideo)
  displayVideo = null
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
  // NOT cleared: a site-level block outlives the recording that discovered it,
  // and the next take's popover should still be able to explain itself.
  cropped.value = false
  tabAudioAvailable.value = false
  micAvailable.value = false
  stopping = false
  // Back to the toolbar's meaning of "record", so a widget take can't leave the
  // next dashboard take cropping to a widget that may no longer exist.
  target.value = { kind: 'dashboard' }
}

function discardResult() {
  if (result.value) URL.revokeObjectURL(result.value.objectUrl)
  result.value = null
}

/**
 * Is a take running against this particular widget?
 *
 * Reads the module refs, so it stays reactive inside a computed. Exported as a
 * plain function so a widget can gate its overlay on it without paying for the
 * whole composable — `useScreenRecorder()` pulls in the wake lock, the file
 * picker and the dashboards store, and there is one of these per widget on the
 * canvas.
 */
export function isRecordingWidget(widgetId: string): boolean {
  const current = target.value
  return (state.value === 'recording' || state.value === 'paused')
    && current.kind === 'widget'
    && current.widgetId === widgetId
}

/** The same, for a whole-screen take. The caller decides which screen is active. */
export function isRecordingScreen(): boolean {
  return (state.value === 'recording' || state.value === 'paused')
    && target.value.kind === 'dashboard'
}

/** No take live, finalizing or waiting to be saved — a page reload would lose nothing. */
export function isScreenRecorderIdle(): boolean {
  return state.value === 'idle'
}

/**
 * Stop the take that is running, from a surface that does not mount the
 * recorder composable (the camera widget's record button).
 *
 * A `starting` phase that never left the picker has no file and no stop
 * control; leaving it up disables that button for good, so it is dropped.
 */
export function requestScreenRecordingStop(): void {
  if (state.value === 'recording' || state.value === 'paused') {
    stopLive?.()
    return
  }
  if (state.value === 'starting') abortScreenRecording()
}

function captureAbandoned(epoch: number): boolean {
  return epoch !== captureEpoch
}

/** Called on account switch: kill a live recording without surfacing a result. */
export function abortScreenRecording() {
  if (state.value === 'idle') return
  captureEpoch++
  if (stopTimer) clearTimeout(stopTimer)
  stopTimer = null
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
  bubbleSize.value = 'md'
  bubbleCentre.value = { x: 1, y: 1 }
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

  // NO camera bubble is drawn here, for any take.
  //
  // The bubble is a real DOM circle (components/capture/CameraBubble.vue) mounted
  // inside whatever the take crops to, and Region Capture includes anything
  // painted over its target — so it is already in `displayVideo`'s pixels.
  // Compositing a second copy here would show two circles, and only one of them
  // could be dragged. This used to be the only bubble, corner-pinned and
  // invisible until playback; see the git history if you need that back.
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
  // What a whole-screen take keeps. 'canvas' stays the default — it is what the
  // recorder has always done, and it is the right answer for showing a dashboard.
  const scope = usePersistedStringState<RecordScope>(
    'nexow-recorder-scope',
    'canvas',
    (s): s is RecordScope => s === 'canvas' || s === 'tab' || s === 'screen'
  )

  function tick() {
    if (state.value !== 'recording') return
    elapsedMs.value = accumulatedMs + (Date.now() - startedAt)

    // Checked here rather than watched: the widget can leave the viewport without
    // any of its own reactive state changing (a workspace slide moves an ancestor),
    // and this timer is already running.
    if (widgetTargetLost()) {
      notify({ level: 'warn', title: t('capture.errors.widgetGone'), source: 'capture', record: false })
      void stop()
      return
    }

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

    // Widget takes crop to an element, so they are always a this-tab capture no
    // matter what the persisted scope says.
    const wholeScreen = target.value.kind === 'dashboard' && scope.value === 'screen'

    return navigator.mediaDevices.getDisplayMedia({
      video: wholeScreen
        // Capture-side bound, the half `applyConstraints` cannot give us. `max`
        // rather than `ideal`: this is a memory ceiling, not a preference, and a
        // capturer is free to ignore `ideal`.
        ? {
            frameRate: { ideal: 30, max: 30 },
            width: { max: MONITOR_CAPTURE_MAX.width },
            height: { max: MONITOR_CAPTURE_MAX.height }
          }
        : { frameRate: { ideal: 30, max: 30 } },
      audio: withAudio,
      // Pointless when the user has asked for a monitor, and semantically the
      // opposite of the request — so it is omitted rather than set false, which
      // keeps this out of the small set of option combinations the spec rejects.
      ...(wholeScreen ? {} : { preferCurrentTab: true }),
      // The guard that closes the old OOM: whole screens never reach the picker
      // unless they ARE the request. Deliberately never paired with a
      // `displaySurface: 'monitor'` constraint — the spec makes 'exclude' plus
      // that combination a TypeError, and the two would drift apart here.
      monitorTypeSurfaces: wholeScreen ? 'include' : 'exclude',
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

  /**
   * What this take crops to.
   *
   * The widget selector keys on the id for the same reason the dashboard one
   * does — every screen of the workspace is mounted at once, so an unkeyed
   * lookup finds an element that may never be rendered. `[data-widget-body]` is
   * WidgetsView's root: the widget's content WITHOUT its header bar, so the
   * hover controls and the recording indicator stay out of frame.
   */
  function cropElement(): HTMLElement | null {
    const t = target.value
    if (t.kind === 'widget') {
      return document.querySelector<HTMLElement>(`[data-widget-body="${CSS.escape(t.widgetId)}"]`)
    }
    // 'tab' and 'screen' keep the whole picked surface — panels, header, toolbar
    // and, for 'screen', everything outside the browser too. Region Capture only
    // applies to a tab surface anyway, so there is nothing to crop there.
    return scope.value === 'canvas' ? activeDashboardCanvas() : null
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
    const el = cropElement()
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
      // A widget take does NOT fall back to the whole tab — `tick` stops it
      // instead. Continuing would silently swap "this widget" for "everything".
      if (target.value.kind === 'widget') return
      cropped.value = false
      void track.cropTo?.(null).catch(() => {})
    })
  }

  /**
   * Has the widget being recorded gone out from under us?
   *
   * Removed, collapsed to a tile (which unmounts the body), or slid off-viewport
   * by a screen or workspace change. Region Capture keeps following the element,
   * so none of these raise an error — the track simply starts producing frames of
   * a region that is never rendered, and the rest of the take comes out grey.
   */
  function widgetTargetLost(): boolean {
    if (target.value.kind !== 'widget') return false
    const el = cropElement()
    return !el || !el.isConnected || !isCroppable(el)
  }

  async function openCamera(): Promise<MediaStream | null> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false
      })
      cameraBlocked.value = false
      return stream
    } catch (e) {
      // A denied camera must NOT abort the recording — the screen is the point.
      const kind = classifyCameraError(e)
      // A site-level block is the confusing failure: the browser remembers the
      // refusal, so no prompt appears and every retry fails identically. Held as
      // state, not just a toast, so the HUD can say what to do about it instead
      // of offering a button that can only fail again.
      cameraBlocked.value = kind === 'denied'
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

  /**
   * Start recording. The finished file arrives on `result` when it stops.
   *
   * With no target this is the toolbar's dashboard take, exactly as before.
   *
   * `includeCamera: false` skips the bubble for this take only. The camera
   * widget passes it because the camera is already on screen, and a second
   * getUserMedia often fails while that device is busy. The persisted bubble
   * preference is left alone.
   */
  async function start(opts: { target?: RecordTarget; includeCamera?: boolean } = {}): Promise<void> {
    const wantCamera = opts.includeCamera ?? cameraRequested.value
    // Guards a double-click on the toolbar button: a second concurrent
    // getDisplayMedia throws, but the first would already have opened devices.
    if (state.value !== 'idle') return
    if (!import.meta.client || !supported.value) {
      notify({ level: 'error', title: t('capture.errors.unsupported'), source: 'capture' })
      return
    }

    const wanted = opts.target ?? { kind: 'dashboard' as const }
    // Region Capture is the whole mechanism for a widget take — without it the
    // picker's surface is the best we could offer, which is not what was asked
    // for. Callers hide the control, but a stale one must not start a take.
    if (wanted.kind === 'widget' && !regionCaptureSupported()) {
      notify({ level: 'error', title: t('capture.errors.widgetUnsupported'), source: 'capture' })
      return
    }
    target.value = wanted
    bubbleCentre.value = readBubbleCentre()

    const requestedMime = pickRecorderMime()
    if (!requestedMime) {
      notify({ level: 'error', title: t('capture.errors.noCodec'), source: 'capture' })
      return
    }

    state.value = 'starting'
    const epoch = captureEpoch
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
      if (captureAbandoned(epoch)) {
        stopStream(stream)
        return
      }
      displayStream = stream

      const displayTrack = stream.getVideoTracks()[0]
      if (!displayTrack) throw new Error('no-video-track')

      await applyRegionCapture(displayTrack)
      if (captureAbandoned(epoch)) return
      // A widget take that didn't crop is recording the whole tab — almost always
      // because the picker was pointed at another tab, a window, or a screen.
      // Recording that anyway would hand back a file of something the user never
      // asked for, so bail while nothing has been written yet.
      if (target.value.kind === 'widget' && !cropped.value) {
        teardown()
        state.value = 'idle'
        notify({ level: 'warn', title: t('capture.errors.widgetNeedsThisTab'), source: 'capture' })
        return
      }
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
      const mic = micRequested.value ? await openMic() : null
      if (captureAbandoned(epoch)) {
        stopStream(mic)
        return
      }
      micStream = mic
      const openedCamera = wantCamera ? await openCamera() : null
      if (captureAbandoned(epoch)) {
        stopStream(openedCamera)
        return
      }
      cameraStream = openedCamera
      cameraStreamRef.value = cameraStream
      cameraLive.value = !!cameraStream
      cameraAvailable.value = !!cameraStream

      // A device unplugged mid-take shouldn't wedge the compositor.
      cameraStream?.getVideoTracks()[0]?.addEventListener('ended', () => {
        cameraLive.value = false
        cameraAvailable.value = false
        cameraStreamRef.value = null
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
      if (captureAbandoned(epoch)) return

      // A source that never reports dimensions is producing no frames at all, and
      // the compositor would happily record its background fill for ten minutes —
      // a uniformly grey video with no error raised anywhere. A bad crop region is
      // the way this actually happens, so drop the crop and give it one more go
      // before accepting that outcome.
      if (!displayVideo.videoWidth && cropped.value) {
        cropped.value = false
        await displayTrack.cropTo?.(null).catch(() => {})
        await waitForFrame(displayVideo)
        if (captureAbandoned(epoch)) return
      }
      if (!displayVideo.videoWidth) {
        notify({ level: 'warn', title: t('capture.errors.blankSource'), source: 'capture', record: false })
      }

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
    const epoch = captureEpoch

    const durationMs = accumulatedMs + (startedAt ? Date.now() - startedAt : 0)
    // Read before teardown() resets the target.
    const label = target.value.kind === 'widget' ? target.value.title : undefined
    state.value = 'finalizing'
    ticker?.stop()
    ticker = null
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }

    const blob = await new Promise<Blob>((resolve) => {
      const settle = (value: Blob) => {
        if (stopTimer) clearTimeout(stopTimer)
        stopTimer = null
        if (onStopped !== settle) return
        onStopped = null
        resolve(value)
      }
      onStopped = settle
      // A recorder whose source died (the screen was torn down, the track
      // ended) can swallow `stop` and never fire `onstop`. The camera widget
      // then stays on "recording" forever, with the button dead and no file.
      stopTimer = setTimeout(() => {
        settle(new Blob(chunks, { type: recordedMime }))
      }, 2000)
      try {
        if (recorder && recorder.state !== 'inactive') recorder.stop()
        else settle(new Blob(chunks, { type: recordedMime }))
      } catch {
        settle(new Blob(chunks, { type: recordedMime }))
      }
    })
    if (captureAbandoned(epoch)) return

    const mime = recordedMime
    teardown()

    if (!blob.size) {
      state.value = 'idle'
      elapsedMs.value = 0
      bytes.value = 0
      notify({ level: 'error', title: t('capture.errors.empty'), source: 'capture' })
      return
    }

    // MediaRecorder writes the MP4 header before it knows how long the take will
    // be and never corrects it, so the file ships claiming the length of its
    // FIRST fragment — about three seconds, whatever the real duration. Chrome
    // and ffmpeg scan the fragments and recover the truth, which is why this
    // never showed up in the review overlay; GStreamer, QuickTime and anything
    // streaming the file from a URL believe the header and stop early. Patched
    // here rather than at each destination, so Save, Share and Publish all hand
    // out the same honest file.
    const repaired = await withRepairedDuration(blob)

    const file = new File([repaired], recordingFileName(mime, new Date(), label), { type: mime })
    result.value = {
      file,
      objectUrl: URL.createObjectURL(file),
      durationMs,
      bytes: file.size,
      needsDurationFix: needsDurationFix(mime)
    }
    elapsedMs.value = durationMs
    bytes.value = file.size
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

  /**
   * Show/hide the bubble mid-recording — and OPEN the camera if there isn't one.
   *
   * The late-open path is the whole point: a denied prompt, a camera another app
   * had open, or simply having the pre-flight switch off all end with a take
   * running and no circle, and the only remedy used to be stopping and starting
   * again. Nothing needs rewiring for it because the bubble is DOM, not part of
   * the encode — the same reason the microphone can be attached late.
   */
  async function toggleCamera() {
    if (cameraStream) {
      cameraLive.value = !cameraLive.value
      return
    }
    if (!recording.value) return
    cameraStream = await openCamera()
    cameraStreamRef.value = cameraStream
    cameraAvailable.value = !!cameraStream
    cameraLive.value = !!cameraStream
    cameraStream?.getVideoTracks()[0]?.addEventListener('ended', () => {
      cameraLive.value = false
      cameraAvailable.value = false
      cameraStreamRef.value = null
    })
  }

  /** Step the bubble through sm → md → lg. The widget bubble's double-click. */
  function cycleBubbleSize() {
    const i = BUBBLE_SIZES.indexOf(bubbleSize.value)
    bubbleSize.value = BUBBLE_SIZES[(i + 1) % BUBBLE_SIZES.length]!
  }

  /**
   * Move the bubble to a normalized centre, clamped to the frame it is being
   * dragged inside. Called once per pointermove, so it deliberately does NOT
   * touch storage — `saveBubble()` does, once, when the drag ends.
   */
  function moveBubble(centre: BubbleCentre, frameW: number, frameH: number) {
    const diameter = bubbleDiameterFor(frameW, frameH, bubbleSize.value)
    bubbleCentre.value = clampBubbleCentre(centre, frameW, frameH, diameter)
  }

  /** Remember where the bubble was left, so the next take opens there. */
  function saveBubble() {
    writeBubbleCentre(bubbleCentre.value)
  }

  /** Where the bubble sits right now inside a `frameW × frameH` widget body. */
  function bubbleIn(frameW: number, frameH: number) {
    return bubblePlacementAt(frameW, frameH, bubbleCentre.value, bubbleSize.value)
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

  stopLive = () => { void stop() }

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
    cameraBlocked,
    micEnabled,
    micAvailable,
    tabAudioEnabled,
    tabAudioAvailable,
    bubbleSize,
    bubbleCentre,
    cropped,
    wasHidden,
    target,
    cameraStream: cameraStreamRef,
    cameraRequested,
    micRequested,
    tabAudioRequested,
    scope,
    maxMs: MAX_RECORDING_MS,
    start,
    stop,
    pause,
    resume,
    toggleMic,
    toggleTabAudio,
    toggleCamera,
    cycleBubbleSize,
    moveBubble,
    saveBubble,
    bubbleIn,
    dismiss,
    save
  }
}
