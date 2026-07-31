// @vitest-environment nuxt
//
// Shake-to-report is a gesture with no UI, which makes both failure directions
// expensive: too sensitive and the bug-report form ambushes someone who put their
// phone down; too dull and the feature does not exist. All of the tuning lives in
// five constants and one handler, so this file pins the DETECTOR itself —
// threshold, sample rate, the three-hits-in-a-second rule, the first-sample guard
// (whose delta is the raw gravity vector and would otherwise trip on every page
// load) and the cooldown that makes one shake open exactly one form.
//
// The other half is the iOS 13+ permission gate: DeviceMotionEvent.requestPermission
// exists only there, must be called from a gesture, and its absence on Android and
// desktop has to read as "granted" rather than "unsupported".

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useShakeGesture } from '~/composables/native/useShakeGesture'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useShakeGesture>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

const vibrate = vi.fn((_pattern: number | number[]) => true)

// --- the motion sensor ----------------------------------------------------

/** Android / desktop: the constructor exists and has no permission gate. */
function withUngatedMotion() {
  stub(window, 'DeviceMotionEvent', class {})
}

/** iOS 13+: the same constructor, plus the gate that must be tapped through. */
function withGatedMotion(answer: () => Promise<'granted' | 'denied' | 'prompt'>) {
  const requestPermission = vi.fn(answer)
  stub(window, 'DeviceMotionEvent', class { static requestPermission = requestPermission })
  return requestPermission
}

/** happy-dom ships a DeviceMotionEvent alias, so "no motion sensor" has to be
 *  made by removing it — there is nothing to restore, every test defines its own. */
function withoutMotion() {
  Reflect.deleteProperty(window, 'DeviceMotionEvent')
}

// Date.now() drives the whole detector. Owning it beats fake timers here: the
// handler never schedules anything, it only compares timestamps.
let clock = 1_700_000_000_000

function at(ms: number) {
  clock = ms
}

/** One sensor sample. Only the DELTA between consecutive samples matters.
 *  Axes are nullable: iOS fills in only the ones it has a reading for. */
function shakeSample(x: number | null, y: number | null, z: number | null) {
  const event = new Event('devicemotion')
  Object.defineProperty(event, 'accelerationIncludingGravity', {
    value: { x, y, z },
    configurable: true
  })
  window.dispatchEvent(event)
}

/** A sample with no acceleration payload at all — what a desktop emits. */
function emptySample() {
  const event = new Event('devicemotion')
  Object.defineProperty(event, 'accelerationIncludingGravity', { value: null, configurable: true })
  window.dispatchEvent(event)
}

/**
 * Rock the phone `count` times, each crossing the threshold, spaced far enough
 * apart to survive the sample-interval filter.
 */
function rock(count: number, startAt = clock, stepMs = 130) {
  for (let i = 0; i < count; i++) {
    at(startAt + i * stepMs)
    shakeSample(i % 2 === 0 ? 30 : 0, 0, 0)
  }
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withShake(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useShakeGesture()
      return () => null
    }
  }))
  api.shakePermission.value = 'unknown'
  return api
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  clock = 1_700_000_000_000
  vibrate.mockClear()
  localStorage.clear()
  stub(navigator, 'vibrate', vibrate)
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

describe('the iOS permission gate', () => {
  it('grants immediately where there is no gate — Android and desktop', async () => {
    withUngatedMotion()
    const api = await withShake()

    await expect(api.requestShakePermission()).resolves.toBe(true)
    expect(api.shakePermission.value).toBe('granted')
  })

  it('remembers a grant from the iOS prompt', async () => {
    const ask = withGatedMotion(async () => 'granted')
    const api = await withShake()

    await expect(api.requestShakePermission()).resolves.toBe(true)
    expect(ask).toHaveBeenCalled()
    expect(api.shakePermission.value).toBe('granted')
  })

  it('remembers a refusal, so the switch can explain itself', async () => {
    withGatedMotion(async () => 'denied')
    const api = await withShake()

    await expect(api.requestShakePermission()).resolves.toBe(false)
    expect(api.shakePermission.value).toBe('denied')
  })

  it('treats "prompt" (the user dismissed the sheet) as a refusal', async () => {
    withGatedMotion(async () => 'prompt')
    const api = await withShake()

    await expect(api.requestShakePermission()).resolves.toBe(false)
    expect(api.shakePermission.value).toBe('denied')
  })

  it('treats a thrown request as a refusal — iOS throws when there is no gesture', async () => {
    withGatedMotion(async () => { throw new DOMException('requires a user gesture', 'NotAllowedError') })
    const api = await withShake()

    await expect(api.requestShakePermission()).resolves.toBe(false)
    expect(api.shakePermission.value).toBe('denied')
  })

  it('refuses on a device with no motion sensor at all', async () => {
    withoutMotion()
    const api = await withShake()

    expect(api.shakeSupported.value).toBe(false)
    await expect(api.requestShakePermission()).resolves.toBe(false)
    expect(api.shakePermission.value).toBe('unknown')
  })
})

describe('detecting a shake', () => {
  it('fires once on three threshold crossings inside the window, and buzzes', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    rock(3)

    expect(onShake).toHaveBeenCalledTimes(1)
    expect(vibrate).toHaveBeenCalled()
  })

  it('is not fooled by two crossings', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    rock(2)

    expect(onShake).not.toHaveBeenCalled()
  })

  it('ignores the very first sample, whose delta is the raw gravity vector', async () => {
    // Without the guard, the first event after page load reads as a delta of ~9.8
    // per axis against a zeroed baseline and a phone lying still would report a
    // shake. Here the first sample is far over the threshold and must not count.
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    at(clock)
    shakeSample(0, 0, -50)
    // Two real crossings after it: three events, but only two hits.
    at(clock + 130)
    shakeSample(0, 0, -20)
    at(clock + 130)
    shakeSample(0, 0, -50)

    expect(onShake).not.toHaveBeenCalled()

    // The third real crossing is what tips it.
    at(clock + 130)
    shakeSample(0, 0, -20)
    expect(onShake).toHaveBeenCalledTimes(1)
  })

  it('ignores gentle movement below the threshold', async () => {
    // Walking with the phone in hand. Ten samples, none of them a shake.
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    for (let i = 0; i < 10; i++) {
      at(clock + 130)
      shakeSample(i % 2 === 0 ? 6 : 0, 0, 0)
    }

    expect(onShake).not.toHaveBeenCalled()
  })

  it('throws away samples that arrive faster than the sample interval', async () => {
    // The sensor runs at ~60 Hz and one shake spans many frames; counting every
    // frame would make three hits trivially easy to reach.
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    for (let i = 0; i < 6; i++) {
      at(clock + 10)
      shakeSample(i % 2 === 0 ? 30 : 0, 0, 0)
    }

    expect(onShake).not.toHaveBeenCalled()
  })

  it('expires hits outside the window, so a slow wobble never adds up', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    const start = clock
    at(start)
    shakeSample(30, 0, 0)
    at(start + 600)
    shakeSample(0, 0, 0)
    at(start + 1300)
    shakeSample(30, 0, 0)

    // The first hit is more than a second old by now, so this is two, not three.
    expect(onShake).not.toHaveBeenCalled()
  })

  it('stays silent for the cooldown, so one shake opens exactly one form', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    const start = clock
    rock(3, start)
    expect(onShake).toHaveBeenCalledTimes(1)

    // Still shaking — the same physical event, which must not open a second form.
    rock(6, start + 400)
    expect(onShake).toHaveBeenCalledTimes(1)

    // Well past the cooldown: a deliberate second shake is allowed through.
    rock(4, start + 4000)
    expect(onShake).toHaveBeenCalledTimes(2)
  })

  it('copes with axes the sensor reports as null', async () => {
    // iOS fills in only the axes it has a reading for. A null has to count as
    // zero: an unguarded null makes the whole delta NaN, and `NaN < 22` is false,
    // so it would sail past the threshold check on every single sample.
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    for (let i = 0; i < 3; i++) {
      at(clock + 130)
      shakeSample(null, i % 2 === 0 ? 30 : 0, null)
    }

    expect(onShake).toHaveBeenCalledTimes(1)
  })

  it('ignores a sample with no acceleration payload', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)

    at(clock)
    emptySample()
    at(clock + 130)
    emptySample()

    expect(onShake).not.toHaveBeenCalled()
  })
})

describe('starting and stopping the watch', () => {
  it('delivers nothing once stopped', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)
    api.stopShakeWatch()

    rock(4)

    expect(onShake).not.toHaveBeenCalled()
  })

  it('re-arms cleanly after a stop', async () => {
    withUngatedMotion()
    const api = await withShake()
    const onShake = vi.fn()
    api.startShakeWatch(onShake)
    api.stopShakeWatch()
    api.startShakeWatch(onShake)

    rock(3)

    expect(onShake).toHaveBeenCalledTimes(1)
  })

  it('swaps the handler without stacking a second listener', async () => {
    // The plugin re-runs this whenever the preference flips; two live listeners
    // would double-fire the report form.
    withUngatedMotion()
    const api = await withShake()
    const first = vi.fn()
    const second = vi.fn()
    api.startShakeWatch(first)
    api.startShakeWatch(second)

    rock(3)

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('binds nothing on a device with no motion sensor', async () => {
    withoutMotion()
    const api = await withShake()
    const onShake = vi.fn()

    api.startShakeWatch(onShake)
    rock(4)

    expect(onShake).not.toHaveBeenCalled()
    expect(() => api.stopShakeWatch()).not.toThrow()
  })

  it('keeps the opt-in preference across a reload', async () => {
    withUngatedMotion()
    const api = await withShake()

    api.shakeEnabled.value = true
    await nextTick()

    expect(localStorage.getItem('nexow-shake-to-report')).toBe('true')
    api.shakeEnabled.value = false
  })
})
