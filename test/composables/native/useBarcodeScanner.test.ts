// @vitest-environment nuxt
//
// QR scanning is a camera loop, so the things worth protecting are the ones that
// leave hardware running or burn a phone's main thread:
//
//  - every refusal path must leave the camera CLOSED. The detector constructor
//    can throw even where the global exists (a platform build with no formats),
//    and that check happens before the camera is opened for a reason;
//  - a decoded value stops the loop by default, but an onResult that answers
//    `false` means "not the code I wanted" and must keep scanning. That single
//    `!== false` is the difference between a scanner and a one-shot;
//  - stopScan and unmount both clear the polling interval AND release the camera;
//  - a frame the detector cannot read is normal, not an error: the next tick gets
//    another go, and nothing surfaces to the user.
//
// The camera and haptics underneath are the real composables — only the device
// APIs (getUserMedia, BarcodeDetector, navigator.vibrate) are faked.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useBarcodeScanner } from '~/composables/native/useBarcodeScanner'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useBarcodeScanner>

const SCAN_INTERVAL_MS = 220

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

// --- fake devices ---------------------------------------------------------

function makeStream() {
  const tracks = [{ stop: vi.fn() }]
  return { tracks, stream: { getTracks: () => tracks } as unknown as MediaStream }
}
let live = makeStream()

const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => live.stream)
const vibrate = vi.fn((_pattern: number | number[]) => true)

const detect = vi.fn(async (_source: unknown): Promise<{ rawValue: string }[]> => [])
let detectorFormats: (string[] | undefined)[] = []
let detectorConstructorFails = false

class FakeBarcodeDetector {
  detect = detect
  constructor(options?: { formats?: string[] }) {
    if (detectorConstructorFails) throw new TypeError('no supported formats on this platform')
    detectorFormats.push(options?.formats)
  }
}

function withCamera() {
  stub(navigator, 'mediaDevices', { getUserMedia })
}

function withDetector() {
  // The composable calls the bare global; the capability probe reads `window`.
  stub(globalThis, 'BarcodeDetector', FakeBarcodeDetector)
  stub(window, 'BarcodeDetector', FakeBarcodeDetector)
}

/** A stand-in <video>: happy-dom's real one has no videoWidth, so the polling
 *  loop would treat every frame as "not ready yet". */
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

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withScanner(): Promise<{ api: Api, video: FakeVideo }> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      useNativeCapabilities().refresh()
      api = useBarcodeScanner()
      return () => null
    }
  }))
  const video = makeVideo()
  api.videoEl.value = video as unknown as HTMLVideoElement
  return { api, video }
}

/** Everything present and permitted — the happy path most tests start from. */
async function readyScanner() {
  withCamera()
  withDetector()
  return withScanner()
}

beforeEach(() => {
  live = makeStream()
  detectorFormats = []
  detectorConstructorFails = false
  getUserMedia.mockReset()
  getUserMedia.mockImplementation(async () => live.stream)
  detect.mockReset()
  detect.mockResolvedValue([])
  vibrate.mockReset()
  vibrate.mockReturnValue(true)
  stub(navigator, 'vibrate', vibrate)
  // Only the loop's clock: leaving setTimeout real keeps mountSuspended's own
  // awaits alive (the same trick useRelativeTime.test.ts uses).
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})

afterEach(() => {
  vi.useRealTimers()
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('scannerSupported', () => {
  it('needs both a detector and a camera', async () => {
    withCamera()
    withDetector()
    const { api } = await withScanner()
    expect(api.scannerSupported.value).toBe(true)
  })

  it('is false on Safari and Firefox, which have no BarcodeDetector', async () => {
    withCamera()
    const { api } = await withScanner()
    expect(api.scannerSupported.value).toBe(false)
  })

  it('is false where there is a detector but no camera to point at anything', async () => {
    withDetector()
    const { api } = await withScanner()
    expect(api.scannerSupported.value).toBe(false)
  })
})

describe('startScan refusals', () => {
  it('does nothing at all when unsupported', async () => {
    withCamera()
    const { api } = await withScanner()

    await expect(api.startScan(() => true)).resolves.toBe(false)
    expect(api.scanning.value).toBe(false)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('never opens the camera when the detector cannot be constructed', async () => {
    // The global exists but this platform build has no formats. Opening the
    // camera first would light the LED for a scan that can never decode.
    detectorConstructorFails = true
    const { api } = await readyScanner()

    await expect(api.startScan(() => true)).resolves.toBe(false)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(api.scanning.value).toBe(false)
  })

  it('stays stopped when the user denies the camera, and surfaces why', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    const { api } = await readyScanner()

    await expect(api.startScan(() => true)).resolves.toBe(false)
    expect(api.scanning.value).toBe(false)
    expect(api.cameraError.value).toBe('denied')

    // And no polling loop was left behind.
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 3)
    expect(detect).not.toHaveBeenCalled()
  })
})

describe('scanning', () => {
  it('opens the rear camera and asks for the formats Nexow shares', async () => {
    const { api } = await readyScanner()
    await expect(api.startScan(() => true)).resolves.toBe(true)

    expect(api.scanning.value).toBe(true)
    const constraints = getUserMedia.mock.calls[0]![0].video as MediaTrackConstraints
    expect(constraints.facingMode).toEqual({ ideal: 'environment' })
    expect(detectorFormats[0]).toContain('qr_code')
  })

  it('reports a decoded value, buzzes, and stops', async () => {
    // The buzz matters: the user is holding the phone at arm's length and may not
    // be looking at the screen when it lands.
    detect.mockResolvedValue([{ rawValue: 'https://nexow.ai/?market=abc' }])
    const onResult = vi.fn((_value: string) => true)
    const { api } = await readyScanner()
    await api.startScan(onResult)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS)

    expect(onResult).toHaveBeenCalledWith('https://nexow.ai/?market=abc')
    expect(api.lastScan.value).toBe('https://nexow.ai/?market=abc')
    expect(vibrate).toHaveBeenCalled()
    expect(api.scanning.value).toBe(false)
    expect(live.tracks[0]!.stop).toHaveBeenCalled()

    // Stopped means stopped: no further frames are pulled.
    const calls = detect.mock.calls.length
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 3)
    expect(detect.mock.calls.length).toBe(calls)
  })

  it('keeps scanning when the handler rejects the code it got', async () => {
    // `false` means "not the code I'm looking for" — a scanner that quit here
    // would need the user to re-open it for every wrong QR in view.
    detect.mockResolvedValue([{ rawValue: 'not-a-nexow-link' }])
    const onResult = vi.fn((_value: string) => false)
    const { api } = await readyScanner()
    await api.startScan(onResult)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 3)

    expect(onResult.mock.calls.length).toBeGreaterThan(1)
    expect(api.scanning.value).toBe(true)
    expect(live.tracks[0]!.stop).not.toHaveBeenCalled()
  })

  it('stops on a handler that returns nothing at all', async () => {
    detect.mockResolvedValue([{ rawValue: 'x' }])
    const { api } = await readyScanner()
    await api.startScan(() => {})

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS)
    expect(api.scanning.value).toBe(false)
  })

  it('waits for the preview to produce a frame before decoding', async () => {
    const { api, video } = await readyScanner()
    video.videoWidth = 0
    await api.startScan(() => true)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 2)
    expect(detect).not.toHaveBeenCalled()
    expect(api.scanning.value).toBe(true)
  })

  it('ignores a frame with nothing in it', async () => {
    const onResult = vi.fn((_value: string) => true)
    const { api } = await readyScanner()
    await api.startScan(onResult)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 2)
    expect(detect).toHaveBeenCalled()
    expect(onResult).not.toHaveBeenCalled()
    expect(api.lastScan.value).toBeNull()
    expect(vibrate).not.toHaveBeenCalled()
    expect(api.scanning.value).toBe(true)
  })

  it('shrugs off a frame the detector chokes on and decodes the next one', async () => {
    detect.mockRejectedValueOnce(new Error('unreadable frame'))
    detect.mockResolvedValue([{ rawValue: 'second-frame' }])
    const onResult = vi.fn((_value: string) => true)
    const { api } = await readyScanner()
    await api.startScan(onResult)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS)
    expect(onResult).not.toHaveBeenCalled()
    expect(api.scanning.value).toBe(true)

    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS)
    expect(onResult).toHaveBeenCalledWith('second-frame')
  })

  it('restarting does not leave two loops running', async () => {
    const { api } = await readyScanner()
    await api.startScan(() => false)
    const first = live
    live = makeStream()
    await api.startScan(() => false)

    expect(first.tracks[0]!.stop).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS)
    expect(detect).toHaveBeenCalledTimes(1)
  })
})

describe('stopping', () => {
  it('clears the loop and releases the camera', async () => {
    const { api } = await readyScanner()
    await api.startScan(() => false)
    api.stopScan()

    expect(api.scanning.value).toBe(false)
    expect(live.tracks[0]!.stop).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 3)
    expect(detect).not.toHaveBeenCalled()
  })

  it('is safe to call when nothing was ever started', async () => {
    const { api } = await readyScanner()
    expect(() => api.stopScan()).not.toThrow()
    expect(api.scanning.value).toBe(false)
  })

  it('runs on unmount, so navigating away closes the camera', async () => {
    const { api } = await readyScanner()
    await api.startScan(() => false)

    wrapper!.unmount()
    wrapper = null

    expect(api.scanning.value).toBe(false)
    expect(live.tracks[0]!.stop).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SCAN_INTERVAL_MS * 3)
    expect(detect).not.toHaveBeenCalled()
  })
})
