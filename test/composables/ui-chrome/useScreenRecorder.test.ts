// @vitest-environment nuxt
//
// A screen recorder has two ways to fail that the user experiences as betrayal
// rather than as a bug, and both are tested here in preference to anything else.
//
// 1. LOSING THE TAKE. A recording that ends without producing a file wastes
//    however long the person just spent talking. The most common way a screen
//    recording ends is not our stop button — it is the browser's own "Stop
//    sharing" bar, which fires `ended` on the display track and nothing else. The
//    MediaRecorder does NOT stop by itself there, because the mixed audio track
//    keeps the recorded stream active, so a missing listener means the take runs
//    on as a frozen frame and the user never sees a file.
//
// 2. LEAVING A DEVICE LIVE. A MediaStream left running keeps the camera light on,
//    which users read — correctly — as an app watching them. So every exit path
//    asserts that EVERY track opened has been stopped: the happy path, a cancelled
//    picker, a failure part-way through start, and an account switch.
//
// The compositor itself is deliberately not tested here. happy-dom has no canvas
// 2D context, no real MediaRecorder and no captureStream, so a test of the draw
// loop would only be testing the fakes. The geometry it depends on is pure and
// covered in test/capture/pipLayout.test.ts instead — the same split
// useScreenCapture already uses for scaleCaptureDimensions.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computed, defineComponent, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import {
  useScreenRecorder,
  abortScreenRecording,
  __resetScreenRecorderForTests
} from '~/composables/ui-chrome/useScreenRecorder'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

// The workspace mounts EVERY screen at once in one translated strip, so the
// active dashboard is what tells the recorder which of them is on screen.
const activeDashboardId = ref('screen-2')
mockNuxtImport('useDashboards', () => () => ({
  activeDashboard: computed(() => ({ id: activeDashboardId.value }))
}))

type Api = ReturnType<typeof useScreenRecorder>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

// --- fake tracks and streams ----------------------------------------------

interface FakeTrack {
  kind: string
  stop: ReturnType<typeof vi.fn>
  addEventListener: (type: string, fn: () => void) => void
  getSettings: () => MediaTrackSettings
  applyConstraints: ReturnType<typeof vi.fn>
  requestFrame?: ReturnType<typeof vi.fn>
  /** Fire the listeners registered for `type` — how we simulate "Stop sharing". */
  emit: (type: string) => void
}

function makeTrack(kind: string, settings: MediaTrackSettings = {}): FakeTrack {
  const listeners: Record<string, (() => void)[]> = {}
  return {
    kind,
    stop: vi.fn(),
    addEventListener: (type, fn) => {
      (listeners[type] ??= []).push(fn)
    },
    getSettings: () => settings,
    applyConstraints: vi.fn(async () => {}),
    emit: (type) => listeners[type]?.forEach(fn => fn())
  }
}

function makeStream(tracks: FakeTrack[]) {
  return {
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio')
  } as unknown as MediaStream
}

// --- the devices this test hands out --------------------------------------

let displayVideoTrack: FakeTrack
let displayAudioTrack: FakeTrack
let cameraTrack: FakeTrack
let micTrack: FakeTrack
let captureTrack: FakeTrack

const getDisplayMedia = vi.fn(async (_options?: DisplayMediaStreamOptions) =>
  makeStream([displayVideoTrack, displayAudioTrack]))
const getUserMedia = vi.fn(async (c: MediaStreamConstraints) =>
  c.video ? makeStream([cameraTrack]) : makeStream([micTrack]))

// --- the fake encoder ------------------------------------------------------

/** What a bare container request resolves to once recording actually starts. */
const RESOLVED_MIME = 'video/webm;codecs=vp9,opus'

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  // Only the bare container is "supported", so the requested string and the one
  // the recorder ends up using differ — as they do in Chrome.
  static isTypeSupported = vi.fn((mime: string) => mime === 'video/webm')
  state: 'inactive' | 'recording' | 'paused' = 'inactive'
  mimeType: string
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public stream: MediaStream, public options?: MediaRecorderOptions) {
    // At construction it still echoes the request…
    this.mimeType = options?.mimeType ?? ''
    FakeMediaRecorder.instances.push(this)
  }
  // …and only resolves the real codecs once recording begins, which is exactly
  // the lag that made an early read report the wrong codecs.
  start() { this.state = 'recording'; this.mimeType = RESOLVED_MIME }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.onstop?.()
  }
  /** Deliver a chunk the way a real recorder does on its timeslice. */
  push(size: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) })
  }
}

function recorderInstance(): FakeMediaRecorder {
  const found = FakeMediaRecorder.instances.at(-1)
  if (!found) throw new Error('no MediaRecorder was constructed')
  return found
}

// --- fake WebAudio ---------------------------------------------------------

const audioClose = vi.fn(async () => {})

class FakeAudioContext {
  createGain() { return { gain: { value: 1 }, connect: vi.fn() } }
  createMediaStreamSource() { return { connect: vi.fn() } }
  createMediaStreamDestination() { return { stream: makeStream([makeTrack('audio')]) } }
  resume() { return Promise.resolve() }
  close() { return audioClose() }
}

// --- harness ---------------------------------------------------------------

let wrapper: VueWrapper | null = null
/** Intrinsic width the fake <video> reports; 0 means "no frames arriving". */
let videoWidth = 1280
/** Intrinsic height to match. Only interesting when a test is checking a rung. */
let videoHeight = 720
/** The 2D context of the last compositor canvas, for asserting what was drawn. */
let canvasCtx: Record<string, ReturnType<typeof vi.fn> | string | number> | null = null
/** The last compositor canvas itself, for asserting the encode size. */
let recorderCanvas: HTMLCanvasElement | null = null
const realCreateElement = document.createElement.bind(document)

function installHardware() {
  stub(navigator, 'mediaDevices', { getDisplayMedia, getUserMedia, enumerateDevices: async () => [] })
  stub(window, 'MediaRecorder', FakeMediaRecorder)
  stub(window, 'AudioContext', FakeAudioContext)
  stub(window, 'MediaStream', class {
    constructor(public tracks: FakeTrack[] = []) {}
    getTracks() { return this.tracks }
    getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
    getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') }
  })
  stub(window, 'CaptureController', undefined)
  stub(window, 'Worker', class {
    onmessage: (() => void) | null = null
    postMessage() {}
    terminate = vi.fn()
  })
  stub(URL, 'createObjectURL', vi.fn(() => 'blob:nexow/recording'))
  stub(URL, 'revokeObjectURL', vi.fn())
}

/** Real elements with the members happy-dom lacks patched on, so appendChild works. */
function installElements() {
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag === 'video') {
      const el = realCreateElement('video') as HTMLVideoElement
      // 0 stands for "this source is sending no frames" — the state a bad crop
      // region leaves the element in.
      Object.defineProperty(el, 'videoWidth', { get: () => videoWidth, configurable: true })
      Object.defineProperty(el, 'videoHeight', { get: () => (videoWidth ? videoHeight : 0), configurable: true })
      Object.defineProperty(el, 'srcObject', { value: null, writable: true, configurable: true })
      el.play = vi.fn(() => Promise.resolve())
      return el
    }
    if (tag === 'canvas') {
      const el = realCreateElement('canvas') as HTMLCanvasElement
      // Held so a test can read the encode size the compositor settled on — the
      // only observable proof that a rung was applied.
      recorderCanvas = el
      el.getContext = vi.fn(() => {
        // Kept so a test can ask what the compositor actually drew. `arc` is the
        // interesting one: it is called only for the camera bubble.
        canvasCtx = {
          fillRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
          beginPath: vi.fn(), arc: vi.fn(), closePath: vi.fn(), clip: vi.fn(), stroke: vi.fn(),
          fillStyle: '', strokeStyle: '', lineWidth: 0
        }
        return canvasCtx
      }) as unknown as typeof el.getContext
      ;(el as unknown as { captureStream: unknown }).captureStream = vi.fn(() => makeStream([captureTrack]))
      return el
    }
    return realCreateElement(tag)
  }) as unknown as typeof document.createElement)
}

async function mountRecorder(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useScreenRecorder()
      return () => null
    }
  }))
  return api
}

/** Start a recording with the given pre-flight choices. */
async function startWith(api: Api, opts: { camera?: boolean, mic?: boolean } = {}) {
  api.cameraRequested.value = opts.camera ?? false
  api.micRequested.value = opts.mic ?? false
  api.tabAudioRequested.value = true
  await api.start()
}

/** Every device track this test handed out. The capture track is ours, not a device. */
function deviceTracks(): FakeTrack[] {
  return [displayVideoTrack, displayAudioTrack, cameraTrack, micTrack]
}

// --- Region Capture ---------------------------------------------------------

const cropTo = vi.fn(async (_target: unknown) => {})
const screens: HTMLElement[] = []

function installRegionCapture() {
  stub(window, 'CropTarget', { fromElement: async (el: Element) => ({ el }) })
  ;(displayVideoTrack as unknown as { cropTo: unknown }).cropTo = cropTo
}

/**
 * Mount several screens the way WorkspacePane does: all in the DOM at once, with
 * only the active one inside the viewport. `onScreen` is which id is visible.
 */
function installScreens(ids: string[], onScreen: string) {
  for (const id of ids) {
    const el = document.createElement('div')
    el.setAttribute('data-nexow-dashboard-canvas', '')
    el.setAttribute('data-dashboard-id', id)
    const visible = id === onScreen
    el.getBoundingClientRect = () => (visible
      ? { width: 1200, height: 700, left: 0, top: 0, right: 1200, bottom: 700 }
      // Off to the side, exactly like an inactive screen in the translated strip.
      : { width: 1200, height: 700, left: 4000, top: 0, right: 5200, bottom: 700 }) as DOMRect
    document.body.appendChild(el)
    screens.push(el)
  }
}

/** Which element a given cropTo call was pointed at (`null` = the crop was cleared). */
function croppedScreenId(call = -1): string | null {
  const args = call < 0 ? cropTo.mock.calls.at(call) : cropTo.mock.calls[call]
  const target = args?.[0] as { el?: Element } | null
  return target?.el?.getAttribute?.('data-dashboard-id') ?? null
}

/** Same, for a widget take: which widget body the crop landed on. */
function croppedWidgetId(call = -1): string | null {
  const args = call < 0 ? cropTo.mock.calls.at(call) : cropTo.mock.calls[call]
  const target = args?.[0] as { el?: Element } | null
  return target?.el?.getAttribute?.('data-widget-body') ?? null
}

/**
 * A widget body inside the active screen — the element a widget take crops to.
 * `visible: false` puts it off-viewport, the state a screen switch leaves it in.
 */
function installWidgetBody(id: string, visible = true): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute('data-widget-body', id)
  el.getBoundingClientRect = () => (visible
    ? { width: 420, height: 300, left: 100, top: 80, right: 520, bottom: 380 }
    : { width: 420, height: 300, left: 4000, top: 80, right: 4420, bottom: 380 }) as DOMRect
  document.body.appendChild(el)
  screens.push(el)
  return el
}

/** Start a widget take with the given pre-flight choices. */
async function startWidget(
  api: Api,
  widgetId: string,
  opts: { camera?: boolean, title?: string } = {}
) {
  api.cameraRequested.value = opts.camera ?? false
  api.micRequested.value = false
  api.tabAudioRequested.value = true
  await api.start({ target: { kind: 'widget', widgetId, title: opts.title ?? 'A widget' } })
}

beforeEach(() => {
  displayVideoTrack = makeTrack('video', { displaySurface: 'browser', width: 1280, height: 720 })
  displayAudioTrack = makeTrack('audio')
  cameraTrack = makeTrack('video')
  micTrack = makeTrack('audio')
  captureTrack = makeTrack('video')
  captureTrack.requestFrame = vi.fn()

  FakeMediaRecorder.instances = []
  // mockReset, not mockClear: a case that forces "nothing supported" would
  // otherwise leave that implementation in place for every test after it.
  FakeMediaRecorder.isTypeSupported.mockReset()
  FakeMediaRecorder.isTypeSupported.mockImplementation(mime => mime === 'video/webm')
  getDisplayMedia.mockClear()
  getDisplayMedia.mockImplementation(async () => makeStream([displayVideoTrack, displayAudioTrack]))
  getUserMedia.mockClear()
  getUserMedia.mockImplementation(async (c: MediaStreamConstraints) =>
    c.video ? makeStream([cameraTrack]) : makeStream([micTrack]))
  audioClose.mockClear()
  cropTo.mockClear()
  activeDashboardId.value = 'screen-2'
  videoWidth = 1280
  videoHeight = 720
  canvasCtx = null
  recorderCanvas = null

  installHardware()
  installElements()
})

afterEach(() => {
  __resetScreenRecorderForTests()
  wrapper?.unmount()
  wrapper = null
  while (screens.length) screens.pop()!.remove()
  vi.restoreAllMocks()
  while (added.length) {
    const entry = added.pop()!
    delete entry.target[entry.key]
  }
})

describe('starting', () => {
  it('asks for the screen before any other device, so the click gesture is still valid', async () => {
    const api = await mountRecorder()
    const order: string[] = []
    getDisplayMedia.mockImplementation(async () => {
      order.push('display')
      return makeStream([displayVideoTrack, displayAudioTrack])
    })
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      order.push(c.video ? 'camera' : 'mic')
      return c.video ? makeStream([cameraTrack]) : makeStream([micTrack])
    })

    await startWith(api, { camera: true, mic: true })

    // getDisplayMedia needs transient user activation; awaiting a permission
    // prompt first burns it and the call throws InvalidStateError.
    expect(order[0]).toBe('display')
    expect(order).toEqual(['display', 'mic', 'camera'])
  })

  it('skips the camera bubble for one take without forgetting the preference', async () => {
    const api = await mountRecorder()
    api.cameraRequested.value = true
    api.micRequested.value = false
    await api.start({ includeCamera: false })

    // The camera widget already holds the device. A second getUserMedia here
    // often fails, and the take would be a screen with a missing bubble.
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(api.cameraLive.value).toBe(false)
    expect(api.cameraRequested.value).toBe(true)
  })

  it('takes whole screens out of the picker', async () => {
    const api = await mountRecorder()
    await startWith(api)

    const options = getDisplayMedia.mock.calls[0]![0]!
    // This — not preferCurrentTab — is what stops "Entire Screen at native
    // resolution", the pick that OOM-killed Chrome the last time this app used
    // getDisplayMedia.
    expect(options.monitorTypeSurfaces).toBe('exclude')
    // Chrome defaults selfBrowserSurface to 'exclude', which would hide the very
    // tab we want to record.
    expect(options.selfBrowserSurface).toBe('include')
    expect(options.surfaceSwitching).toBe('exclude')
  })

  it('labels the file with the codecs the encoder settled on, not the ones requested', async () => {
    const api = await mountRecorder()
    await startWith(api)

    // The request was for a bare container…
    expect(recorderInstance().options?.mimeType).toBe('video/webm')
    recorderInstance().push(2048)
    await api.stop()

    // …but Chrome resolves the codecs lazily, so reading mimeType at construction
    // understates what is in the file. The Blob's type reaches canShare({files})
    // and the Storage upload's contentType, so it has to be the resolved value.
    expect(api.result.value?.file.type).toBe(RESOLVED_MIME)
    // The container — and so the extension the Community upload derives from the
    // file name — is the same either way.
    expect(api.result.value?.file.name).toMatch(/\.webm$/)
    expect(api.result.value?.needsDurationFix).toBe(true)
  })

  it('ignores a second start while one is already running', async () => {
    const api = await mountRecorder()
    await startWith(api)
    await api.start()

    // A double-click would otherwise open a second set of devices and leak the first.
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
  })

  it('refuses to start when no container is supported', async () => {
    FakeMediaRecorder.isTypeSupported.mockReturnValue(false)
    const api = await mountRecorder()
    await startWith(api)

    // An unset mimeType would leave us unable to name the file we produced.
    expect(getDisplayMedia).not.toHaveBeenCalled()
    expect(api.state.value).toBe('idle')
  })
})

describe('region capture picks the screen the user is looking at', () => {
  // This is the bug that shipped: a bare `[data-nexow-dashboard-canvas]` selector
  // grabbed the FIRST screen in the DOM. WorkspacePane mounts every screen at
  // once in a translated strip, so that is usually one sitting outside the
  // viewport — and cropping to a region that is never rendered records a
  // uniformly grey video, with no error raised anywhere.
  it('crops to the ACTIVE screen, not the first one in the DOM', async () => {
    installScreens(['screen-1', 'screen-2', 'screen-3'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api)

    expect(cropTo).toHaveBeenCalledTimes(1)
    expect(croppedScreenId()).toBe('screen-2')
    expect(api.cropped.value).toBe(true)
  })

  it('refuses to crop when the target is off-viewport', async () => {
    // Nothing on screen: cropping here would blank the whole recording. A bit of
    // app chrome in frame is the far better failure.
    installScreens(['screen-1', 'screen-2'], 'none-of-them')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api)

    expect(cropTo).not.toHaveBeenCalled()
    expect(api.cropped.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })

  it('drops the crop when the user switches screens mid-recording', async () => {
    installScreens(['screen-1', 'screen-2', 'screen-3'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api)
    expect(api.cropped.value).toBe(true)

    // The cropped element slides out of the viewport; the rest of the take would
    // be grey. Falling back to the full tab keeps the recording usable.
    activeDashboardId.value = 'screen-3'
    await vi.waitFor(() => expect(api.cropped.value).toBe(false))
    expect(cropTo).toHaveBeenLastCalledWith(null)
    expect(api.state.value).toBe('recording')
  })

  it('drops a crop that is producing no picture at all', async () => {
    installScreens(['screen-1', 'screen-2'], 'screen-2')
    installRegionCapture()
    // A cropped region that never renders yields a track with no frames, so the
    // <video> never reports dimensions — which is what turns the whole take grey.
    videoWidth = 0
    const api = await mountRecorder()
    await startWith(api)

    // It aimed at the right screen…
    expect(croppedScreenId(0)).toBe('screen-2')
    // …but no frames came back, so rather than record ten minutes of background
    // fill the crop is released and the source gets another chance.
    expect(cropTo).toHaveBeenLastCalledWith(null)
    expect(api.cropped.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })

  it('never draws a camera bubble into the encode', async () => {
    // The circle is a DOM element inside the cropped region, so Region Capture
    // has already put it in these pixels. `arc` is only ever called to clip and
    // stroke a composited bubble — a second one the user could not drag.
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api, { camera: true })

    expect(api.cameraLive.value).toBe(true)
    expect(canvasCtx?.arc).not.toHaveBeenCalled()
    expect(api.cameraStream.value).not.toBeNull()
  })

  it('records uncropped where Region Capture does not exist', async () => {
    installScreens(['screen-2'], 'screen-2')
    const api = await mountRecorder()
    await startWith(api)

    expect(api.cropped.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })
})

// Recording ONE widget is the same machine pointed at a different element, but
// with the opposite failure policy. A dashboard take that loses its crop still
// records something the user can use; a widget take that loses its crop is
// recording the whole tab, which is not what the button in the widget's header
// promised. So every case below asserts a stop or an abort where the dashboard
// equivalent asserts a graceful degrade.
describe('recording a single widget', () => {
  it('crops to the widget body, not to the screen it sits on', async () => {
    installScreens(['screen-1', 'screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7')

    // The body element, not the box: the header bar and its hover controls stay
    // out of frame, which is what lets the record button live there.
    expect(croppedWidgetId()).toBe('w-7')
    expect(api.cropped.value).toBe(true)
    expect(api.state.value).toBe('recording')
  })

  it('picks the right widget when several are mounted', async () => {
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-1')
    installWidgetBody('w-2')
    installWidgetBody('w-3')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-2')

    expect(croppedWidgetId()).toBe('w-2')
  })

  it('aborts rather than recording the whole tab when the crop fails', async () => {
    // What the user did: picked another tab, a window, or a whole screen in the
    // sharing picker. Recording that anyway hands back a file of something they
    // never asked for.
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    cropTo.mockRejectedValueOnce(new Error('not a self-capture'))
    const api = await mountRecorder()
    await startWidget(api, 'w-7', { camera: true })

    expect(api.state.value).toBe('idle')
    expect(api.result.value).toBeNull()
    // The crop is applied before the camera and microphone are opened, so an
    // abort here costs no device at all — not even a moment of camera light for
    // a recording that was never going to happen.
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(displayVideoTrack.stop).toHaveBeenCalled()
    expect(displayAudioTrack.stop).toHaveBeenCalled()
  })

  it('aborts when the widget body is not on screen', async () => {
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7', false)
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7')

    expect(cropTo).not.toHaveBeenCalled()
    expect(api.state.value).toBe('idle')
  })

  it('refuses to start where Region Capture does not exist', async () => {
    // Firefox and Safari. A dashboard take degrades to the full tab here; a
    // widget take has nothing to degrade to, so the picker is never opened.
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    const api = await mountRecorder()
    await startWidget(api, 'w-7')

    expect(getDisplayMedia).not.toHaveBeenCalled()
    expect(api.state.value).toBe('idle')
  })

  it('stops the take when the widget leaves the screen', async () => {
    installScreens(['screen-2'], 'screen-2')
    const body = installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7')
    recorderInstance().push(2048)

    // Removed, collapsed to a tile, or slid away by a screen change: Region
    // Capture keeps following the element and raises nothing, so the rest of the
    // take would come out grey.
    body.remove()
    await vi.waitFor(() => expect(api.state.value).toBe('reviewing'), { timeout: 3000 })
    // A stop, not a discard — whatever was recorded before it vanished survives.
    expect(api.result.value?.bytes).toBe(2048)
  })

  it('keeps recording the dashboard when a widget disappears', async () => {
    // The guard is scoped to widget takes; a dashboard take must not stop just
    // because some widget on it was removed.
    installScreens(['screen-2'], 'screen-2')
    const body = installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api)

    body.remove()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(api.state.value).toBe('recording')
  })

  it('names the file after the widget', async () => {
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7', { title: 'BTC Order Book' })
    recorderInstance().push(1024)
    await api.stop()

    expect(api.result.value?.file.name).toContain('btc-order-book')
  })

  it('publishes the camera stream for the DOM circle to bind to', async () => {
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7', { camera: true })

    expect(api.cameraLive.value).toBe(true)
    expect(api.cameraStream.value).not.toBeNull()
  })

  it('forgets the widget once the take ends, so the next one is a dashboard take', async () => {
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    await startWidget(api, 'w-7')
    recorderInstance().push(512)
    await api.stop()

    // A stale target would have the toolbar's next recording cropping to a widget
    // that may no longer exist.
    expect(api.target.value).toEqual({ kind: 'dashboard' })
  })
})

describe('what a whole-screen take keeps in frame', () => {
  it('crops to the active screen by default', async () => {
    installScreens(['screen-1', 'screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    expect(api.scope.value).toBe('canvas')
    await startWith(api)

    expect(croppedScreenId()).toBe('screen-2')
    expect(api.cropped.value).toBe(true)
  })

  it('keeps the whole tab when the scope says so', async () => {
    // Panels, header and toolbar are the point of this scope — cropping them
    // away is exactly what the user asked not to happen.
    installScreens(['screen-1', 'screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    api.scope.value = 'tab'
    await startWith(api)

    expect(cropTo).not.toHaveBeenCalled()
    expect(api.cropped.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })

  it('does not let the scope leak into a widget take', async () => {
    // 'tab' is about whole-screen takes; a widget take crops to the widget or it
    // is not a widget take at all.
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    api.scope.value = 'tab'
    await startWidget(api, 'w-7')

    expect(croppedWidgetId()).toBe('w-7')
    expect(api.state.value).toBe('recording')
  })

  it('only opens the picker to monitors when the monitor scope is chosen', async () => {
    // The whole OOM guard is this one option, so it gets asserted from both sides
    // rather than only in the state that happens to be the default.
    const api = await mountRecorder()
    api.scope.value = 'screen'
    await startWith(api)

    const options = getDisplayMedia.mock.calls[0]![0]!
    expect(options.monitorTypeSurfaces).toBe('include')
    // Asking to prefer this tab while asking for a monitor is a contradiction,
    // and omitting it keeps this clear of the option pairs the spec rejects.
    expect(options.preferCurrentTab).toBeUndefined()
    // What replaces the exclusion: a capture-side ceiling. `applyConstraints`
    // after the fact would only bound the encode.
    const video = options.video as MediaTrackConstraints
    expect(video.width).toEqual({ max: 1920 })
    expect(video.height).toEqual({ max: 1080 })
  })

  it('drops a monitor surface to the 720p rung', async () => {
    // The second half of the guard. A 1080p source encoded at the 1080p rung
    // would come back unchanged, so the shrink is the whole assertion.
    displayVideoTrack = makeTrack('video', { displaySurface: 'monitor', width: 1920, height: 1080 })
    getDisplayMedia.mockImplementation(async () => makeStream([displayVideoTrack, displayAudioTrack]))
    videoWidth = 1920
    videoHeight = 1080

    const api = await mountRecorder()
    api.scope.value = 'screen'
    await startWith(api)

    expect(recorderCanvas?.width).toBe(1280)
    expect(recorderCanvas?.height).toBe(720)
  })

  it('never crops a monitor take', async () => {
    // Region Capture applies to a tab surface only; cropping a monitor to a
    // dashboard element that is not on that monitor is how you record grey.
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    api.scope.value = 'screen'
    await startWith(api)

    expect(cropTo).not.toHaveBeenCalled()
    expect(api.cropped.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })

  it('keeps monitors out of the picker for a widget take, whatever the scope says', async () => {
    // A widget take is always a this-tab capture. Letting the persisted scope
    // unlock monitors here would hand back a surface that can never be cropped.
    installScreens(['screen-2'], 'screen-2')
    installWidgetBody('w-7')
    installRegionCapture()
    const api = await mountRecorder()
    api.scope.value = 'screen'
    await startWidget(api, 'w-7')

    const options = getDisplayMedia.mock.calls[0]![0]!
    expect(options.monitorTypeSurfaces).toBe('exclude')
    expect(options.preferCurrentTab).toBe(true)
    expect(croppedWidgetId()).toBe('w-7')
  })
})

describe('turning the camera on mid-take', () => {
  it('opens a camera that was never requested', async () => {
    // The recovery path for a denied prompt, a camera another app had open, or
    // simply leaving the pre-flight switch off: no restart required.
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api, { camera: false })
    expect(api.cameraAvailable.value).toBe(false)

    await api.toggleCamera()

    expect(api.cameraLive.value).toBe(true)
    expect(api.cameraStream.value).not.toBeNull()
  })

  it('stops that late camera with everything else', async () => {
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    const api = await mountRecorder()
    await startWith(api, { camera: false })
    await api.toggleCamera()
    recorderInstance().push(256)
    await api.stop()

    // A camera opened late is still a camera light left on if it is missed.
    expect(cameraTrack.stop).toHaveBeenCalled()
  })

  it('remembers a site-level block, so the UI can stop pretending a retry helps', async () => {
    // The confusing failure: the browser remembers the refusal per origin, so no
    // prompt appears and every retry fails the same way. The app has to say where
    // the fix actually lives.
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video) throw new DOMException('no', 'NotAllowedError')
      return makeStream([micTrack])
    })
    const api = await mountRecorder()
    await startWith(api, { camera: true })

    expect(api.cameraBlocked.value).toBe(true)
    expect(api.cameraLive.value).toBe(false)
  })

  it('clears the block once the camera actually opens', async () => {
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    getUserMedia.mockImplementationOnce(async () => { throw new DOMException('no', 'NotAllowedError') })
    const api = await mountRecorder()
    await startWith(api, { camera: true })
    expect(api.cameraBlocked.value).toBe(true)

    // The user allowed it in browser settings and clicked the HUD button.
    await api.toggleCamera()

    expect(api.cameraBlocked.value).toBe(false)
    expect(api.cameraLive.value).toBe(true)
  })

  it('keeps the block after the take ends', async () => {
    // It outlives the recording that discovered it — the next take's popover
    // should still be able to explain why there is no circle.
    installScreens(['screen-2'], 'screen-2')
    installRegionCapture()
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video) throw new DOMException('no', 'NotAllowedError')
      return makeStream([micTrack])
    })
    const api = await mountRecorder()
    await startWith(api, { camera: true })
    recorderInstance().push(256)
    await api.stop()

    expect(api.cameraBlocked.value).toBe(true)
  })

  it('does nothing when there is no take to add it to', async () => {
    const api = await mountRecorder()
    await api.toggleCamera()

    expect(getUserMedia).not.toHaveBeenCalled()
    expect(api.cameraLive.value).toBe(false)
  })
})

describe('degrading instead of aborting', () => {
  it('keeps recording the screen when the camera is denied', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video) throw new DOMException('no', 'NotAllowedError')
      return makeStream([micTrack])
    })
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })

    // The screen is the point of the feature; losing the bubble is not a reason
    // to throw the whole recording away.
    expect(api.state.value).toBe('recording')
    expect(api.cameraLive.value).toBe(false)
    // …and the HUD hides its bubble controls, rather than offering a toggle that
    // silently does nothing.
    expect(api.cameraAvailable.value).toBe(false)
    api.toggleCamera()
    expect(api.cameraLive.value).toBe(false)
  })

  it('keeps the bubble toggleable when the camera did open', async () => {
    const api = await mountRecorder()
    await startWith(api, { camera: true })

    expect(api.cameraAvailable.value).toBe(true)
    expect(api.cameraLive.value).toBe(true)
    api.toggleCamera()
    expect(api.cameraLive.value).toBe(false)
    api.toggleCamera()
    expect(api.cameraLive.value).toBe(true)
  })

  it('keeps recording when the microphone is unavailable', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (!c.video) throw new DOMException('busy', 'NotReadableError')
      return makeStream([cameraTrack])
    })
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })

    expect(api.state.value).toBe('recording')
    expect(api.micAvailable.value).toBe(false)
  })

  it('reports that the chosen surface gave no tab audio', async () => {
    getDisplayMedia.mockImplementation(async () => makeStream([displayVideoTrack]))
    const api = await mountRecorder()
    await startWith(api)

    // The picker's "share audio" checkbox may be unticked, and Firefox/Safari drop
    // the request silently — the HUD must reflect what we got, not what we asked.
    expect(api.tabAudioAvailable.value).toBe(false)
    expect(api.state.value).toBe('recording')
  })
})

describe('finalizing', () => {
  it('produces a file when the user stops from the browser’s own sharing bar', async () => {
    const api = await mountRecorder()
    await startWith(api)
    recorderInstance().push(4096)

    // The MediaRecorder does not stop by itself here: the mixed audio track keeps
    // the recorded stream active. Without the `ended` listener the take would run
    // on as a frozen frame and never reach the user.
    displayVideoTrack.emit('ended')
    await vi.waitFor(() => expect(api.state.value).toBe('reviewing'))

    expect(api.result.value?.bytes).toBe(4096)
    expect(api.result.value?.objectUrl).toBe('blob:nexow/recording')
  })

  it('stops and keeps what was captured when the size cap is hit', async () => {
    const api = await mountRecorder()
    await startWith(api)

    recorderInstance().push(1024)
    recorderInstance().push(210 * 1024 * 1024)
    await vi.waitFor(() => expect(api.state.value).toBe('reviewing'))

    // Everything recorded before the cap survives — the cap is a stop, not a discard.
    expect(api.result.value?.bytes).toBe(1024 + 210 * 1024 * 1024)
  })

  it('finalizes once, not twice, when stop races the track ending', async () => {
    const api = await mountRecorder()
    await startWith(api)
    recorderInstance().push(512)

    const first = api.stop()
    displayVideoTrack.emit('ended')
    await first
    await vi.waitFor(() => expect(api.state.value).toBe('reviewing'))

    // Count only the recording's URL — the frame ticker mints one of its own for
    // the worker blob, so a bare call count would prove nothing.
    const videoUrls = (URL.createObjectURL as unknown as ReturnType<typeof vi.fn>).mock.calls
      .filter(([arg]) => (arg as Blob)?.type?.startsWith('video/'))
    expect(videoUrls).toHaveLength(1)
  })

  it('reports an empty recording rather than offering a zero-byte file', async () => {
    const api = await mountRecorder()
    await startWith(api)
    await api.stop()

    expect(api.result.value).toBeNull()
    expect(api.state.value).toBe('idle')
  })

  it('excludes paused time from the measured duration', async () => {
    const api = await mountRecorder()
    await startWith(api)
    api.pause()
    expect(api.state.value).toBe('paused')
    const atPause = api.elapsedMs.value
    api.resume()
    expect(api.state.value).toBe('recording')
    expect(atPause).toBeLessThan(1000)
  })
})

describe('releasing devices', () => {
  it('stops every track after a normal recording', async () => {
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })
    recorderInstance().push(256)
    await api.stop()

    for (const track of deviceTracks()) expect(track.stop).toHaveBeenCalled()
    // An open AudioContext keeps the audio device alive and the tab's "playing
    // audio" indicator lit long after the recording ended.
    expect(audioClose).toHaveBeenCalled()
  })

  it('leaves nothing running when the user cancels the picker', async () => {
    getDisplayMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })

    expect(api.state.value).toBe('idle')
    // Asking for the screen first is what makes this true: a camera opened before
    // the picker would still be live here, light and all.
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(cameraTrack.stop).not.toHaveBeenCalled()
  })

  it('stops the devices it already opened when start fails part-way through', async () => {
    const api = await mountRecorder()
    // The canvas is built after the screen, mic and camera are already open.
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') {
        const el = realCreateElement('canvas') as HTMLCanvasElement
        el.getContext = vi.fn(() => null) as unknown as typeof el.getContext
        return el
      }
      if (tag === 'video') {
        const el = realCreateElement('video') as HTMLVideoElement
        Object.defineProperty(el, 'videoWidth', { value: 1280, configurable: true })
        Object.defineProperty(el, 'videoHeight', { value: 720, configurable: true })
        Object.defineProperty(el, 'srcObject', { value: null, writable: true, configurable: true })
        el.play = vi.fn(() => Promise.resolve())
        return el
      }
      return realCreateElement(tag)
    }) as unknown as typeof document.createElement)

    await startWith(api, { camera: true, mic: true })

    expect(api.state.value).toBe('idle')
    for (const track of deviceTracks()) expect(track.stop).toHaveBeenCalled()
  })

  it('tears down on an account switch without surfacing a half-finished take', async () => {
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })
    recorderInstance().push(1024)

    abortScreenRecording()

    // A live recording belongs to the account that started it.
    expect(api.state.value).toBe('idle')
    expect(api.result.value).toBeNull()
    for (const track of deviceTracks()) expect(track.stop).toHaveBeenCalled()
  })

  it('is idempotent — a second teardown is a no-op, not a double stop', async () => {
    const api = await mountRecorder()
    await startWith(api, { camera: true, mic: true })
    recorderInstance().push(128)
    await api.stop()

    const before = displayVideoTrack.stop.mock.calls.length
    abortScreenRecording()
    expect(displayVideoTrack.stop.mock.calls.length).toBe(before)
    expect(audioClose).toHaveBeenCalledTimes(1)
  })

  it('revokes the preview URL when the review is dismissed', async () => {
    const api = await mountRecorder()
    await startWith(api)
    recorderInstance().push(64)
    await api.stop()

    api.dismiss()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:nexow/recording')
    expect(api.result.value).toBeNull()
  })
})
