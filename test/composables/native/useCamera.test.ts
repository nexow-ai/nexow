// @vitest-environment nuxt
//
// The camera is the one device API in the app with a visible consequence for
// getting it wrong: a MediaStream left running keeps the phone's camera LED on
// after the modal closes, which the user reads (correctly) as being spied on. So
// the tests that matter most here are the RELEASE paths — stop() is idempotent,
// restarting releases the previous stream, a failed start leaves nothing running,
// and unmounting the component that opened the camera closes it.
//
// The rest pins the contract the UI depends on:
//  - getUserMedia is asked with `ideal` constraints, never `exact`, so a laptop
//    with only a front camera still gets a stream instead of OverconstrainedError;
//  - every DOMException getUserMedia can throw maps onto an error the UI can
//    explain — 'denied' and 'inUse' need very different wording;
//  - `handheld` gates whether "take a photo" is offered at all;
//  - capturePhoto answers null rather than throwing before the first frame lands.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useCamera, type CameraError } from '~/composables/native/useCamera'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useCamera>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

// --- the fake device ------------------------------------------------------

function makeStream(trackCount = 2) {
  const tracks = Array.from({ length: trackCount }, () => ({ stop: vi.fn() }))
  return { tracks, stream: { getTracks: () => tracks } as unknown as MediaStream }
}

let live = makeStream()

const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => live.stream)
const enumerateDevices = vi.fn(async (): Promise<MediaDeviceInfo[]> => [])

function withCameraHardware() {
  stub(navigator, 'mediaDevices', { getUserMedia, enumerateDevices })
}

/** A stand-in <video>: happy-dom's real one rejects a non-MediaStream srcObject
 *  and has no videoWidth at all, so neither branch of capturePhoto is reachable. */
function makeVideo(width = 1280, height = 720) {
  return {
    srcObject: null as unknown,
    muted: false,
    videoWidth: width,
    videoHeight: height,
    setAttribute: vi.fn((_name: string, _value: string) => {}),
    play: vi.fn(() => Promise.resolve())
  }
}
type FakeVideo = ReturnType<typeof makeVideo>

// --- the fake canvas capturePhoto draws into ------------------------------

const drawImage = vi.fn((_source: unknown, _x: number, _y: number) => {})
let canvasContext: unknown = { drawImage }
let toBlobResult: Blob | null = null
const toBlob = vi.fn((cb: (blob: Blob | null) => void, _type?: string, _quality?: number) => { cb(toBlobResult) })
const fakeCanvas = { width: 0, height: 0, getContext: vi.fn((_type: string) => canvasContext), toBlob }

const realCreateElement = document.createElement.bind(document)

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withCamera(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useCamera()
      return () => null
    }
  }))
  return api
}

/** Start the camera with a preview element attached, as a real caller does. */
async function started(): Promise<{ api: Api, video: FakeVideo }> {
  withCameraHardware()
  const api = await withCamera()
  const video = makeVideo()
  api.videoEl.value = video as unknown as HTMLVideoElement
  await api.startCamera()
  return { api, video }
}

beforeEach(() => {
  live = makeStream()
  getUserMedia.mockReset()
  getUserMedia.mockImplementation(async () => live.stream)
  enumerateDevices.mockReset()
  enumerateDevices.mockResolvedValue([])
  drawImage.mockClear()
  toBlob.mockClear()
  fakeCanvas.getContext.mockClear()
  fakeCanvas.width = 0
  fakeCanvas.height = 0
  canvasContext = { drawImage }
  toBlobResult = new Blob(['jpeg-bytes'], { type: 'image/jpeg' })
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas' ? fakeCanvas : realCreateElement(tag)) as unknown as typeof document.createElement)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('support and form factor', () => {
  it('reports no camera when the browser has no mediaDevices', async () => {
    const api = await withCamera()
    expect(api.cameraSupported.value).toBe(false)
    expect(api.handheld.value).toBe(false)
  })

  it('offers "take a photo" only on touch-first hardware', async () => {
    // A laptop webcam is a camera the user points at their own face; the button
    // that says "scan this" has no business being there.
    withCameraHardware()
    stub(window, 'matchMedia', (q: string) => ({ matches: q.includes('coarse'), media: q }))
    const api = await withCamera()
    expect(api.cameraSupported.value).toBe(true)
    expect(api.handheld.value).toBe(true)
  })

  it('is not handheld on a desktop with a fine pointer', async () => {
    withCameraHardware()
    stub(window, 'matchMedia', (q: string) => ({ matches: false, media: q }))
    const api = await withCamera()
    expect(api.handheld.value).toBe(false)
  })

  it('refuses to start, and says why, where the API is absent', async () => {
    const api = await withCamera()
    await expect(api.startCamera()).resolves.toBe(false)
    expect(api.cameraError.value).toBe('unsupported')
    expect(api.cameraActive.value).toBe(false)
    expect(getUserMedia).not.toHaveBeenCalled()
  })
})

describe('startCamera', () => {
  it('asks for the rear camera with ideal — never exact — constraints', async () => {
    // `exact` would throw OverconstrainedError on a laptop with only a front
    // camera; the fallback to whatever exists is the point.
    const { api } = await started()
    const constraints = getUserMedia.mock.calls[0]![0]
    const video = constraints.video as MediaTrackConstraints
    expect(video.facingMode).toEqual({ ideal: 'environment' })
    expect(video.width).toEqual({ ideal: 1280 })
    expect(constraints.audio).toBe(false)
    expect(api.cameraActive.value).toBe(true)
    expect(api.cameraError.value).toBeNull()
  })

  it('honours a selfie request and a custom width', async () => {
    withCameraHardware()
    const api = await withCamera()
    await api.startCamera({ facing: 'user', width: 640 })
    const video = getUserMedia.mock.calls[0]![0].video as MediaTrackConstraints
    expect(video.facingMode).toEqual({ ideal: 'user' })
    expect(video.width).toEqual({ ideal: 640 })
  })

  it('attaches the stream to the preview and makes it playable inline on iOS', async () => {
    // Without playsinline + muted, iOS refuses to play the preview and the user
    // sees a frozen black rectangle that looks exactly like a broken camera.
    const { video } = await started()
    expect(video.srcObject).toBe(live.stream)
    expect(video.setAttribute).toHaveBeenCalledWith('playsinline', 'true')
    expect(video.muted).toBe(true)
    expect(video.play).toHaveBeenCalled()
  })

  it('still counts as started when the engine refuses to autoplay the preview', async () => {
    withCameraHardware()
    const api = await withCamera()
    const video = makeVideo()
    video.play.mockImplementationOnce(() => Promise.reject(new DOMException('gesture required', 'NotAllowedError')))
    api.videoEl.value = video as unknown as HTMLVideoElement

    await expect(api.startCamera()).resolves.toBe(true)
    expect(api.cameraActive.value).toBe(true)
    expect(api.cameraError.value).toBeNull()
  })

  it('starts happily with no preview element bound yet', async () => {
    withCameraHardware()
    const api = await withCamera()
    await expect(api.startCamera()).resolves.toBe(true)
    expect(api.cameraActive.value).toBe(true)
  })

  it('releases the previous stream before opening a new one', async () => {
    // Switching front/rear must not leave the first camera held open.
    const first = live
    const { api } = await started()
    live = makeStream()
    await api.startCamera({ facing: 'user' })

    for (const track of first.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(api.cameraActive.value).toBe(true)
  })
})

describe('error classification', () => {
  const cases: { name: string, expected: CameraError }[] = [
    { name: 'NotAllowedError', expected: 'denied' },
    { name: 'SecurityError', expected: 'denied' },
    { name: 'NotFoundError', expected: 'notFound' },
    { name: 'OverconstrainedError', expected: 'notFound' },
    { name: 'NotReadableError', expected: 'inUse' },
    { name: 'AbortError', expected: 'inUse' }
  ]

  for (const { name, expected } of cases) {
    it(`maps ${name} to '${expected}'`, async () => {
      withCameraHardware()
      getUserMedia.mockRejectedValueOnce(new DOMException('nope', name))
      const api = await withCamera()

      await expect(api.startCamera()).resolves.toBe(false)
      expect(api.cameraError.value).toBe(expected)
      expect(api.cameraActive.value).toBe(false)
    })
  }

  it("falls back to 'unknown' for anything that isn't a DOMException", async () => {
    withCameraHardware()
    getUserMedia.mockRejectedValueOnce(new TypeError('boom'))
    const api = await withCamera()

    await expect(api.startCamera()).resolves.toBe(false)
    expect(api.cameraError.value).toBe('unknown')
  })

  it('leaves nothing running after a failed start', async () => {
    const { api, video } = await started()
    live = makeStream()
    getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    await api.startCamera()

    expect(api.cameraActive.value).toBe(false)
    expect(video.srcObject).toBeNull()
    for (const track of live.tracks) expect(track.stop).not.toHaveBeenCalled()
  })
})

describe('stopCamera', () => {
  it('stops every track and detaches the preview', async () => {
    const { api, video } = await started()
    api.stopCamera()

    for (const track of live.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(video.srcObject).toBeNull()
    expect(api.cameraActive.value).toBe(false)
  })

  it('is idempotent — a second call does not re-stop a released device', async () => {
    const { api } = await started()
    api.stopCamera()
    expect(() => api.stopCamera()).not.toThrow()
    for (const track of live.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('is safe before anything was ever started', async () => {
    const api = await withCamera()
    expect(() => api.stopCamera()).not.toThrow()
    expect(api.cameraActive.value).toBe(false)
  })

  it('runs on unmount, so closing the modal turns the camera LED off', async () => {
    // The leak with teeth: a stream surviving its component keeps the hardware
    // indicator lit, which users read as the app spying on them.
    await started()
    wrapper!.unmount()
    wrapper = null
    for (const track of live.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
  })
})

describe('capturePhoto', () => {
  it('answers null when there is no preview at all', async () => {
    withCameraHardware()
    const api = await withCamera()
    await expect(api.capturePhoto()).resolves.toBeNull()
  })

  it('answers null before the first frame has landed', async () => {
    // videoWidth stays 0 until the stream produces a frame; shooting then would
    // hand back a zero-sized image.
    withCameraHardware()
    const api = await withCamera()
    api.videoEl.value = makeVideo(0, 0) as unknown as HTMLVideoElement
    await expect(api.capturePhoto()).resolves.toBeNull()
    expect(toBlob).not.toHaveBeenCalled()
  })

  it('draws the frame at its native size and encodes it as JPEG', async () => {
    const { api, video } = await started()
    const blob = await api.capturePhoto()

    expect(fakeCanvas.width).toBe(1280)
    expect(fakeCanvas.height).toBe(720)
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0)
    expect(toBlob.mock.calls[0]![1]).toBe('image/jpeg')
    expect(toBlob.mock.calls[0]![2]).toBe(0.9)
    expect(blob).toBe(toBlobResult)
  })

  it('forwards a custom JPEG quality', async () => {
    const { api } = await started()
    await api.capturePhoto(0.5)
    expect(toBlob.mock.calls[0]![2]).toBe(0.5)
  })

  it('answers null when the browser will not give a 2d context', async () => {
    canvasContext = null
    const { api } = await started()
    await expect(api.capturePhoto()).resolves.toBeNull()
    expect(toBlob).not.toHaveBeenCalled()
  })

  it('resolves null when the encoder produces nothing', async () => {
    toBlobResult = null
    const { api } = await started()
    await expect(api.capturePhoto()).resolves.toBeNull()
  })
})

describe('listCameras', () => {
  it('is empty where there is no camera API', async () => {
    const api = await withCamera()
    await expect(api.listCameras()).resolves.toEqual([])
    expect(enumerateDevices).not.toHaveBeenCalled()
  })

  it('keeps only the video inputs', async () => {
    enumerateDevices.mockResolvedValue([
      { kind: 'audioinput', deviceId: 'mic', label: '', groupId: 'g' },
      { kind: 'videoinput', deviceId: 'front', label: '', groupId: 'g' },
      { kind: 'videoinput', deviceId: 'rear', label: '', groupId: 'g' },
      { kind: 'audiooutput', deviceId: 'spk', label: '', groupId: 'g' }
    ] as MediaDeviceInfo[])
    withCameraHardware()
    const api = await withCamera()

    const cameras = await api.listCameras()
    expect(cameras.map(c => c.deviceId)).toEqual(['front', 'rear'])
  })

  it('answers empty rather than throwing when enumeration is blocked', async () => {
    enumerateDevices.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'))
    withCameraHardware()
    const api = await withCamera()
    await expect(api.listCameras()).resolves.toEqual([])
  })
})
