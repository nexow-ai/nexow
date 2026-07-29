// @vitest-environment nuxt
//
// Haptics is a garnish that must never become a dependency: it is a no-op on
// every iPhone, it can be switched off, and the engine can refuse a call
// outright. The tests below are all about those three ways of doing nothing
// gracefully — plus the one real behaviour, which is that the user's preference
// actually silences it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useHaptics } from '~/composables/native/useHaptics'

type Haptics = ReturnType<typeof useHaptics>

/** Mount a component just to get a composable with a working Nuxt context. */
async function withHaptics(): Promise<Haptics> {
  let api: Haptics | null = null
  const Harness = defineComponent({
    setup() {
      api = useHaptics()
      return () => null
    }
  })
  await mountSuspended(Harness)
  return api!
}

const vibrate = vi.fn(() => true)

beforeEach(() => {
  vibrate.mockReset()
  vibrate.mockReturnValue(true)
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true })
  localStorage.clear()
})

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).vibrate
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
    const pattern = vibrate.mock.calls[0]![0] as number[]
    expect(pattern.length).toBeGreaterThan(3)
  })

  it('stays silent when the user has turned haptics off', async () => {
    const api = await withHaptics()
    api.hapticsEnabled.value = false
    api.haptic('error')
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('is on by default', async () => {
    // A phone that can buzz should; the switch is one tap away for anyone who
    // disagrees.
    const { hapticsEnabled } = await withHaptics()
    expect(hapticsEnabled.value).toBe(true)
  })

  it('does nothing on a device with no vibration motor', async () => {
    delete (navigator as unknown as Record<string, unknown>).vibrate
    const { haptic, hapticsAvailable } = await withHaptics()
    expect(hapticsAvailable.value).toBe(false)
    expect(() => haptic('tap')).not.toThrow()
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
