// @vitest-environment happy-dom
//
// The wake registry: sync modules register recovery hooks; the bindings decide WHEN
// "we're back" is worth reacting to. Pinned here:
//  * a tab hidden longer than the away threshold wakes on becoming visible;
//  * a quick tab-flick does NOT (waking would turn every alt-tab into network calls);
//  * 'online' always wakes; clustered events coalesce behind the cooldown;
//  * unregistering stops delivery.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { onWake, triggerWake, __resetWake } from '~/sync/wake'

let visibility: 'visible' | 'hidden' = 'visible'

function setVisibility(v: 'visible' | 'hidden') {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  __resetWake()
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
})

afterEach(() => {
  __resetWake()
  vi.useRealTimers()
})

describe('wake', () => {
  it('fires hooks when the tab becomes visible after a real absence', () => {
    const hook = vi.fn()
    onWake(hook)

    setVisibility('hidden')
    vi.advanceTimersByTime(16_000)
    setVisibility('visible')

    expect(hook).toHaveBeenCalledTimes(1)
  })

  it('stays quiet on a quick tab flick', () => {
    const hook = vi.fn()
    onWake(hook)

    setVisibility('hidden')
    vi.advanceTimersByTime(2_000)
    setVisibility('visible')

    expect(hook).not.toHaveBeenCalled()
  })

  it('fires on the network coming back, and coalesces clustered events', () => {
    const hook = vi.fn()
    onWake(hook)

    window.dispatchEvent(new Event('online'))
    // A same-instant burst (online + visibility + pageshow all land together).
    window.dispatchEvent(new Event('online'))
    expect(hook).toHaveBeenCalledTimes(1)

    // After the cooldown a new signal fires again.
    vi.advanceTimersByTime(1_100)
    window.dispatchEvent(new Event('online'))
    expect(hook).toHaveBeenCalledTimes(2)
  })

  it('stops delivering after unregister, and survives a throwing sibling hook', () => {
    const bad = vi.fn(() => {
      throw new Error('boom')
    })
    const good = vi.fn()
    const offBad = onWake(bad)
    onWake(good)

    triggerWake()
    expect(good).toHaveBeenCalledTimes(1)

    offBad()
    vi.advanceTimersByTime(1_100)
    triggerWake()
    expect(bad).toHaveBeenCalledTimes(1)
    expect(good).toHaveBeenCalledTimes(2)
  })
})
