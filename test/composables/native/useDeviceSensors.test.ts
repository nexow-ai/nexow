// @vitest-environment nuxt
//
// Four unrelated leaf APIs share this file because they share a shape: one call,
// one permission, one piece of state. What they also share is that each one is
// absent on most browsers, so the "capability missing" branch is the common path
// and has to answer with a value the UI can render — false, 'unsupported', null —
// never a throw and never undefined.
//
// Beyond that, each has one behaviour that is genuinely load-bearing:
//   orientation — a plain tab is refused BY SPEC, so a refusal is normal traffic
//                 and must leave `orientationLocked` false rather than bubbling;
//   geolocation — the three GeolocationPositionError codes mean three different
//                 things to the user ("you said no" / "no fix" / "too slow") and
//                 collapsing them loses the only actionable information;
//   network     — constrainedNetwork gates the megabyte-sized fetches, so a
//                 missing Network Information API must read as "unconstrained",
//                 not as "constrained";
//   idle        — onIdle fires on the transition INTO idle only. The change event
//                 also fires on the way back, and re-locking the app because the
//                 user just returned is the bug the source comment calls out.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useDeviceSensors, type Coordinates, type GeoError } from '~/composables/native/useDeviceSensors'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useDeviceSensors>
type Caps = ReturnType<typeof useNativeCapabilities>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Class globals are referenced bare (`new IdleDetector()`) AND probed via
 *  `'IdleDetector' in window`; under vitest those are not always the same object. */
function stubGlobalClass(key: string, value: unknown) {
  stub(window, key, value)
  if ((globalThis as unknown as object) !== (window as unknown as object)) stub(globalThis, key, value)
}

// --- orientation ----------------------------------------------------------

const lock = vi.fn(async (_to: OrientationLockType) => {})
const unlock = vi.fn(() => {})

function withOrientationLock() {
  stub(window.screen, 'orientation', { lock, unlock })
}

// --- geolocation ----------------------------------------------------------

function position(latitude: number, longitude: number, accuracy: number): GeolocationPosition {
  return { coords: { latitude, longitude, accuracy }, timestamp: 0 } as unknown as GeolocationPosition
}

function failure(code: 1 | 2 | 3): GeolocationPositionError {
  return {
    code,
    message: '',
    PERMISSION_DENIED: 1,
    POSITION_UNAVAILABLE: 2,
    TIMEOUT: 3
  } as GeolocationPositionError
}

let answerPosition: (ok: PositionCallback, fail: PositionErrorCallback) => void =
  ok => ok(position(41.38, 2.17, 12))

const getCurrentPosition = vi.fn((
  ok: PositionCallback,
  fail: PositionErrorCallback,
  _options?: PositionOptions
) => { answerPosition(ok, fail) })

function withGeolocation() {
  stub(navigator, 'geolocation', { getCurrentPosition })
}

// --- network --------------------------------------------------------------

const connectionListen = vi.fn((_type: string, _cb: () => void) => {})

function withConnection(effectiveType: string | undefined, saveData: boolean) {
  stub(navigator, 'connection', { effectiveType, saveData, addEventListener: connectionListen })
}

// --- idle detection -------------------------------------------------------

let idlePermission: PermissionState = 'granted'
let idleStartThrows = false

class FakeIdleDetector {
  static instances: FakeIdleDetector[] = []
  static requestPermission = vi.fn(async (): Promise<PermissionState> => idlePermission)

  userState: 'active' | 'idle' | null = 'active'
  screenState: 'locked' | 'unlocked' | null = 'unlocked'
  options: { threshold?: number, signal?: AbortSignal } | null = null
  private listeners: (() => void)[] = []

  addEventListener = (type: string, cb: () => void) => {
    if (type === 'change') this.listeners.push(cb)
  }

  start = vi.fn(async (options?: { threshold?: number, signal?: AbortSignal }) => {
    this.options = options ?? null
    if (idleStartThrows) throw new Error('permission revoked mid-flight')
  })

  /** Deliver the OS's 'change' event, the only thing this API ever emits. */
  fire(userState: 'active' | 'idle', screenState: 'locked' | 'unlocked' = 'unlocked') {
    this.userState = userState
    this.screenState = screenState
    for (const cb of [...this.listeners]) cb()
  }

  constructor() {
    FakeIdleDetector.instances.push(this)
  }
}

function withIdleDetection() {
  stubGlobalClass('IdleDetector', FakeIdleDetector)
}

function lastDetector(): FakeIdleDetector {
  return FakeIdleDetector.instances[FakeIdleDetector.instances.length - 1]!
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null
let caps!: Caps

async function withSensors(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      caps = useNativeCapabilities()
      caps.refresh()
      api = useDeviceSensors()
      return () => null
    }
  }))
  // useState survives a mount; normalise the shared sensor state.
  api.orientationLocked.value = false
  api.online.value = true
  api.effectiveType.value = null
  api.saveData.value = false
  api.userIdle.value = false
  api.screenLocked.value = false
  return api
}

/**
 * Model a browser that simply does not have geolocation.
 *
 * Deleting the property is not enough here: happy-dom declares `geolocation` on
 * Navigator.prototype (as a "not implemented" getter), so `'geolocation' in
 * navigator` answers yes no matter what we do to the instance. The shared
 * capability cache IS the input the composable reads, so writing it is the
 * faithful way to say "this browser can't" — every other API in this file is
 * absent for real.
 */
function withoutGeolocation() {
  caps.supported.value = { ...caps.supported.value, geolocation: false }
}

beforeEach(() => {
  lock.mockClear()
  lock.mockResolvedValue(undefined)
  unlock.mockClear()
  unlock.mockImplementation(() => {})
  getCurrentPosition.mockClear()
  answerPosition = ok => ok(position(41.38, 2.17, 12))
  connectionListen.mockClear()
  FakeIdleDetector.instances = []
  FakeIdleDetector.requestPermission.mockClear()
  idlePermission = 'granted'
  idleStartThrows = false
  localStorage.clear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('orientation lock', () => {
  it('reports no support, and never calls the API, in a browser without it', async () => {
    const api = await withSensors()
    expect(api.orientationLockSupported.value).toBe(false)

    await expect(api.lockOrientation()).resolves.toBe(false)
    expect(lock).not.toHaveBeenCalled()
  })

  it('pins the screen to landscape by default', async () => {
    withOrientationLock()
    const api = await withSensors()

    await expect(api.lockOrientation()).resolves.toBe(true)

    expect(lock).toHaveBeenCalledWith('landscape')
    expect(api.orientationLocked.value).toBe(true)
  })

  it('honours an explicit orientation', async () => {
    withOrientationLock()
    const api = await withSensors()
    await api.lockOrientation('portrait-primary')
    expect(lock).toHaveBeenCalledWith('portrait-primary')
  })

  it('reports a refusal instead of throwing — a plain tab is refused by spec', async () => {
    withOrientationLock()
    lock.mockRejectedValue(new Error('SecurityError'))
    const api = await withSensors()
    api.orientationLocked.value = true

    await expect(api.lockOrientation()).resolves.toBe(false)
    expect(api.orientationLocked.value).toBe(false)
  })

  it('releases the lock and clears the flag', async () => {
    withOrientationLock()
    const api = await withSensors()
    await api.lockOrientation()

    api.unlockOrientation()

    expect(unlock).toHaveBeenCalled()
    expect(api.orientationLocked.value).toBe(false)
  })

  it('still clears the flag when unlock() throws', async () => {
    withOrientationLock()
    unlock.mockImplementation(() => { throw new Error('InvalidStateError') })
    const api = await withSensors()
    await api.lockOrientation()

    expect(() => api.unlockOrientation()).not.toThrow()
    expect(api.orientationLocked.value).toBe(false)
  })

  it('does not call unlock on a browser that cannot lock', async () => {
    const api = await withSensors()
    api.unlockOrientation()
    expect(unlock).not.toHaveBeenCalled()
  })
})

const geoCases: [1 | 2 | 3, GeoError][] = [
  [1, 'denied'],
  [3, 'timeout'],
  [2, 'unavailable']
]

describe('geolocation', () => {
  it('answers "unsupported" without prompting', async () => {
    const api = await withSensors()
    withoutGeolocation()

    await expect(api.getPosition()).resolves.toBe('unsupported')
    expect(getCurrentPosition).not.toHaveBeenCalled()
  })

  it('resolves the coordinates, asking for a cheap low-accuracy fix', async () => {
    // A dashboard widget wants a city, not a doorstep: high accuracy costs GPS
    // power and a much longer wait.
    withGeolocation()
    const api = await withSensors()

    const expected: Coordinates = { latitude: 41.38, longitude: 2.17, accuracy: 12 }
    await expect(api.getPosition(4000)).resolves.toEqual(expected)
    expect(getCurrentPosition.mock.calls[0]![2]).toEqual({
      enableHighAccuracy: false,
      timeout: 4000,
      maximumAge: 60_000
    })
  })

  it('defaults to a ten second timeout', async () => {
    withGeolocation()
    const api = await withSensors()
    await api.getPosition()
    expect(getCurrentPosition.mock.calls[0]![2]?.timeout).toBe(10_000)
  })

  it.each(geoCases)('maps error code %i onto %s', async (code, expected) => {
    // Three codes the user can act on differently — "you said no" needs a
    // settings link, "no fix" needs "try outdoors", "too slow" needs a retry.
    withGeolocation()
    answerPosition = (_ok, fail) => fail(failure(code))
    const api = await withSensors()

    await expect(api.getPosition()).resolves.toBe(expected)
  })
})

describe('network status', () => {
  it('mirrors the browser: online plus the connection hints', async () => {
    withConnection('4g', false)
    stub(navigator, 'onLine', true)
    const api = await withSensors()

    api.readNetwork()

    expect(api.online.value).toBe(true)
    expect(api.effectiveType.value).toBe('4g')
    expect(api.saveData.value).toBe(false)
    expect(api.constrainedNetwork.value).toBe(false)
  })

  it('reads as unconstrained on a browser with no Network Information API', async () => {
    // Safari and Firefox. Guessing "constrained" here would permanently disable
    // the heavy fetches for most of the web.
    const api = await withSensors()
    expect(api.networkInfoSupported.value).toBe(false)

    api.readNetwork()

    expect(api.effectiveType.value).toBeNull()
    expect(api.saveData.value).toBe(false)
    expect(api.constrainedNetwork.value).toBe(false)
  })

  it.each(['slow-2g', '2g'])('treats %s as a constrained connection', async (type) => {
    withConnection(type, false)
    const api = await withSensors()
    api.readNetwork()
    expect(api.constrainedNetwork.value).toBe(true)
  })

  it('treats the OS data saver as constrained whatever the speed', async () => {
    withConnection('4g', true)
    const api = await withSensors()
    api.readNetwork()
    expect(api.constrainedNetwork.value).toBe(true)
  })

  it('tracks going offline and coming back', async () => {
    withConnection('4g', false)
    stub(navigator, 'onLine', true)
    const api = await withSensors()

    api.startNetworkWatch()
    expect(api.online.value).toBe(true)

    stub(navigator, 'onLine', false)
    window.dispatchEvent(new Event('offline'))
    expect(api.online.value).toBe(false)

    stub(navigator, 'onLine', true)
    window.dispatchEvent(new Event('online'))
    expect(api.online.value).toBe(true)
  })

  it('binds the connection listener once, however often the watch is started', async () => {
    withConnection('3g', false)
    const api = await withSensors()

    api.startNetworkWatch()
    api.startNetworkWatch()

    expect(connectionListen).toHaveBeenCalledTimes(1)
    expect(connectionListen.mock.calls[0]![0]).toBe('change')
  })
})

describe('idle detection', () => {
  it('does nothing on a browser without the API', async () => {
    const api = await withSensors()
    expect(api.idleSupported.value).toBe(false)

    await expect(api.startIdleWatch()).resolves.toBe(false)
    expect(FakeIdleDetector.instances).toHaveLength(0)
    expect(FakeIdleDetector.requestPermission).not.toHaveBeenCalled()
  })

  it('stops at the permission prompt when the user refuses', async () => {
    withIdleDetection()
    idlePermission = 'denied'
    const api = await withSensors()

    await expect(api.startIdleWatch()).resolves.toBe(false)
    expect(FakeIdleDetector.requestPermission).toHaveBeenCalled()
    expect(FakeIdleDetector.instances).toHaveLength(0)
  })

  it('applies the spec floor of sixty seconds, and honours anything above it', async () => {
    withIdleDetection()
    const api = await withSensors()

    await expect(api.startIdleWatch(5)).resolves.toBe(true)
    expect(lastDetector().options?.threshold).toBe(60_000)

    await api.startIdleWatch(300)
    expect(lastDetector().options?.threshold).toBe(300_000)
  })

  it('fires onIdle on the way INTO idle, and not on the way back', async () => {
    // The change event fires in both directions. Locking the app because the user
    // just came back would be absurd — that is what the guard in the source is for.
    withIdleDetection()
    const onIdle = vi.fn()
    const api = await withSensors()
    await api.startIdleWatch(60, onIdle)

    lastDetector().fire('idle')
    expect(onIdle).toHaveBeenCalledTimes(1)
    expect(api.userIdle.value).toBe(true)

    // A repeat while still idle is not a new transition.
    lastDetector().fire('idle')
    expect(onIdle).toHaveBeenCalledTimes(1)

    lastDetector().fire('active')
    expect(api.userIdle.value).toBe(false)
    expect(onIdle).toHaveBeenCalledTimes(1)

    lastDetector().fire('idle')
    expect(onIdle).toHaveBeenCalledTimes(2)
  })

  it('counts a locked screen as away, and reports the lock separately', async () => {
    withIdleDetection()
    const onIdle = vi.fn()
    const api = await withSensors()
    await api.startIdleWatch(60, onIdle)

    lastDetector().fire('active', 'locked')

    expect(api.screenLocked.value).toBe(true)
    expect(api.userIdle.value).toBe(true)
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('reports a failed start rather than throwing', async () => {
    withIdleDetection()
    idleStartThrows = true
    const api = await withSensors()

    await expect(api.startIdleWatch()).resolves.toBe(false)
  })

  it('aborts the detector and clears the away flag when stopped', async () => {
    withIdleDetection()
    const api = await withSensors()
    await api.startIdleWatch(60)
    lastDetector().fire('idle')
    const signal = lastDetector().options?.signal

    api.stopIdleWatch()

    expect(signal?.aborted).toBe(true)
    expect(api.userIdle.value).toBe(false)
  })

  it('replaces a running watch rather than stacking two detectors', async () => {
    withIdleDetection()
    const api = await withSensors()
    await api.startIdleWatch(60)
    const first = lastDetector().options?.signal

    await api.startIdleWatch(60)

    expect(first?.aborted).toBe(true)
    expect(lastDetector().options?.signal?.aborted).toBe(false)
  })
})
