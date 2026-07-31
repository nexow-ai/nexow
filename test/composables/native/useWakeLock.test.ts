// @vitest-environment nuxt
//
// The wake lock exists because the sentinel is fragile BY DESIGN: the browser
// takes it back every time the document hides, so "the user asked to stay awake"
// (keepAwake, persisted) and "we are currently holding a lock" (wakeLockActive)
// are two different facts that have to be kept in step by hand.
//
// Everything that can go wrong here goes wrong silently — a dropped sentinel
// looks exactly like a held one from the outside — so these tests pin the whole
// machine: never request while hidden, never hold two sentinels, drop the flag
// when the browser reclaims the lock, re-arm on the way back to visible, and
// swallow every refusal (low battery, power saver, policy) without throwing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useWakeLock } from '~/composables/native/useWakeLock'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useWakeLock>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

// --- the fake sentinel ----------------------------------------------------

interface FakeSentinel {
  release: () => Promise<void>
  addEventListener: (type: string, cb: () => void) => void
  /** Fire the 'release' event a browser sends when it reclaims the lock. */
  drop: () => void
}

let sentinels: FakeSentinel[] = []
let releaseThrows = false

const request = vi.fn(async (_type: string): Promise<FakeSentinel> => {
  const listeners: (() => void)[] = []
  const sentinel: FakeSentinel = {
    release: async () => {
      if (releaseThrows) throw new Error('already released')
      sentinel.drop()
    },
    addEventListener: (type, cb) => { if (type === 'release') listeners.push(cb) },
    drop: () => { for (const cb of listeners.splice(0)) cb() }
  }
  sentinels.push(sentinel)
  return sentinel
})

function withWakeLockApi() {
  stub(navigator, 'wakeLock', { request })
}

function setVisibility(state: 'visible' | 'hidden') {
  stub(document, 'visibilityState', state)
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withWakeLock(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useWakeLock()
      return () => null
    }
  }))
  // useState and the persisted preference outlive a single mount; start clean.
  api.wakeLockActive.value = false
  api.keepAwake.value = false
  request.mockClear()
  sentinels = []
  return api
}

beforeEach(() => {
  releaseThrows = false
  sentinels = []
  request.mockClear()
  localStorage.clear()
  setVisibility('visible')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('holding the lock', () => {
  it('never touches the API on a browser that has no wake lock', async () => {
    const api = await withWakeLock()
    expect(api.wakeLockSupported.value).toBe(false)
    await api.acquire()
    expect(request).not.toHaveBeenCalled()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('acquires a screen sentinel and reports the lock as held', async () => {
    withWakeLockApi()
    const api = await withWakeLock()
    expect(api.wakeLockSupported.value).toBe(true)

    await api.acquire()

    expect(request).toHaveBeenCalledWith('screen')
    expect(api.wakeLockActive.value).toBe(true)
  })

  it('holds exactly one sentinel — a second acquire is a no-op', async () => {
    // Two live sentinels on one document is the failure the module comment calls
    // out: releasing one leaves the screen awake with nothing tracking it.
    withWakeLockApi()
    const api = await withWakeLock()

    await api.acquire()
    await api.acquire()

    expect(request).toHaveBeenCalledTimes(1)
    expect(sentinels).toHaveLength(1)
  })

  it('refuses to request while the document is hidden', async () => {
    // The spec rejects a hidden request; asking anyway just burns a rejection and
    // logs a console error on every tab switch.
    withWakeLockApi()
    setVisibility('hidden')
    const api = await withWakeLock()

    await api.acquire()

    expect(request).not.toHaveBeenCalled()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('swallows a refused request and reports the lock as not held', async () => {
    // Low battery / OS power saver / policy block. The user asked and can't have
    // it; that is not a crash and not a toast.
    withWakeLockApi()
    request.mockRejectedValueOnce(new Error('NotAllowedError'))
    const api = await withWakeLock()

    await expect(api.acquire()).resolves.toBeUndefined()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('clears the flag when the browser reclaims the lock, so the next acquire re-arms', async () => {
    withWakeLockApi()
    const api = await withWakeLock()
    await api.acquire()
    expect(api.wakeLockActive.value).toBe(true)

    // What the browser does on hide: fires 'release' behind our back.
    sentinels[0]!.drop()
    expect(api.wakeLockActive.value).toBe(false)

    await api.acquire()
    expect(request).toHaveBeenCalledTimes(2)
    expect(api.wakeLockActive.value).toBe(true)
  })
})

describe('releasing the lock', () => {
  it('drops the sentinel and the flag', async () => {
    withWakeLockApi()
    const api = await withWakeLock()
    await api.acquire()

    await api.release()

    expect(api.wakeLockActive.value).toBe(false)
    // Nothing is held any more, so acquiring again really does request.
    await api.acquire()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('is a no-op when nothing is held', async () => {
    withWakeLockApi()
    const api = await withWakeLock()
    await expect(api.release()).resolves.toBeUndefined()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('swallows a sentinel that is already gone', async () => {
    withWakeLockApi()
    releaseThrows = true
    const api = await withWakeLock()
    await api.acquire()

    await expect(api.release()).resolves.toBeUndefined()
    expect(api.wakeLockActive.value).toBe(false)
  })
})

// This block binds document-level listeners and a keepAwake watcher that outlive
// the mount, so it runs LAST: an earlier instance's watcher would otherwise fire
// during the exact-count assertions above.
describe('the intent → sentinel manager', () => {
  it('follows the preference, and re-arms after the browser drops the lock on hide', async () => {
    withWakeLockApi()
    const api = await withWakeLock()

    api.startWakeLockManager()
    await nextTick()
    // Intent is off at boot: nothing is requested.
    expect(request).not.toHaveBeenCalled()

    api.keepAwake.value = true
    await nextTick()
    await Promise.resolve()
    expect(request).toHaveBeenCalled()
    expect(api.wakeLockActive.value).toBe(true)

    // The tab hides: the browser reclaims the sentinel without asking.
    sentinels[0]!.drop()
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(api.wakeLockActive.value).toBe(false)

    // …and coming back must re-acquire. This is the whole reason the file exists.
    request.mockClear()
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(request).toHaveBeenCalled()
    expect(api.wakeLockActive.value).toBe(true)

    // Turning the preference off releases it.
    api.keepAwake.value = false
    await nextTick()
    await Promise.resolve()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('ignores visibility changes when the user has not asked to stay awake', async () => {
    withWakeLockApi()
    const api = await withWakeLock()

    api.startWakeLockManager()
    // The plugin is the only caller, but binding twice must not stack a second
    // watcher and a second visibility listener onto the same document.
    api.startWakeLockManager()
    await nextTick()
    request.mockClear()

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()

    expect(request).not.toHaveBeenCalled()
    expect(api.wakeLockActive.value).toBe(false)
  })

  it('persists the user\'s intent across a reload', async () => {
    withWakeLockApi()
    const api = await withWakeLock()
    api.keepAwake.value = true
    await nextTick()
    expect(localStorage.getItem('nexow-keep-awake')).toBe('true')
  })
})
