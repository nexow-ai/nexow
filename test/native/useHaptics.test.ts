// @vitest-environment nuxt
//
// Haptics is a garnish that must never become a dependency: it is a no-op on
// every iPhone, it can be switched off, and the engine can refuse a call
// outright. The tests below are all about those three ways of doing nothing
// gracefully — plus the one real behaviour, which is that the user's preference
// actually silences it.
//
// Both composables involved hold app-scoped useState (the capability probe
// caches, the preference persists), and that state outlives a single
// mountSuspended here — so each test re-probes and re-states the preference
// explicitly rather than trusting the previous test's leftovers.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useHaptics } from '~/composables/native/useHaptics'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Haptics = ReturnType<typeof useHaptics>

const vibrate = vi.fn((..._args: any[]) => true)

function setVibrate(present: boolean) {
  if (present) {
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true })
  } else {
    Object.defineProperty(navigator, 'vibrate', { value: undefined, configurable: true, writable: true })
  }
}

/** Mount a harness to get the composable under a working Nuxt context, with the
 *  capability cache re-probed against whatever this test stubbed. */
async function withHaptics(): Promise<Haptics> {
  let api: Haptics | null = null
  const Harness = defineComponent({
    setup() {
      useNativeCapabilities().refresh()
      api = useHaptics()
      return () => null
    }
  })
  await mountSuspended(Harness)
  api!.hapticsEnabled.value = true
  return api!
}

beforeEach(() => {
  vibrate.mockReset()
  vibrate.mockReturnValue(true)
  setVibrate(true)
  localStorage.clear()
})

describe('useHaptics', () => {
  it('buzzes with the pattern for the named feedback', async () => {
    const { haptic } = await withHaptics()
    haptic('tap')
    expect(vibrate).toHaveBeenCalledWith([8])
  })

  it('defaults to a tap when no pattern is named', async () => {
    const { haptic } = await withHaptics()
    haptic()
    expect(vibrate).toHaveBeenCalledWith([8])
  })

  it('uses a longer, noticeable pattern for errors', async () => {
    // The only feedback the user is meant to actually register.
    const { haptic } = await withHaptics()
    haptic('error')
    const pattern = vibrate.mock.calls[0]![0] as unknown as number[]
    expect(pattern.length).toBeGreaterThan(3)
  })

  it('stays silent when the user has turned haptics off', async () => {
    const api = await withHaptics()
    api.hapticsEnabled.value = false
    api.haptic('error')
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('reports availability from the capability probe', async () => {
    const { hapticsAvailable } = await withHaptics()
    expect(hapticsAvailable.value).toBe(true)
  })

  it('does nothing on a device with no vibration motor', async () => {
    // Every iPhone. The call must be a silent no-op, not a crash.
    setVibrate(false)
    const { haptic, hapticsAvailable } = await withHaptics()
    expect(hapticsAvailable.value).toBe(false)
    expect(() => haptic('tap')).not.toThrow()
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('swallows an engine that refuses the call', async () => {
    // Browsers drop vibrate() outside a user gesture, and some throw. Nothing in
    // the app may depend on a buzz having happened.
    vibrate.mockImplementation(() => { throw new Error('blocked by policy') })
    const { haptic } = await withHaptics()
    expect(() => haptic('success')).not.toThrow()
  })

  it('cancels an in-flight pattern with silence()', async () => {
    const { silence } = await withHaptics()
    silence()
    expect(vibrate).toHaveBeenCalledWith(0)
  })
})
