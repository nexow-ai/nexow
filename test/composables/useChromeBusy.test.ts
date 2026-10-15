// @vitest-environment happy-dom
//
// The gate that parks the app's infinite decorations mid-gesture. What matters here is
// LIVENESS: a stuck "busy" means decorations that never animate again for the rest of
// the session, silently, and the pointer bookkeeping is the part that can drift.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  whenChromeQuiet,
  markChromeBusy,
  releaseChromeBusy,
  refreshChromeBusy,
  useChromeBusy,
  installChromeBusyListeners,
  __resetChromeBusy
} from '~/composables/ui-chrome/useChromeBusy'

const busy = () => useChromeBusy().value
const attr = () => document.documentElement.hasAttribute('data-nexow-busy')

beforeEach(() => {
  vi.useFakeTimers()
  __resetChromeBusy()
})
afterEach(() => {
  __resetChromeBusy()
  vi.useRealTimers()
})

describe('chrome busy gate', () => {
  it('goes quiet on a pointer down and comes back after the tail', async () => {
    markChromeBusy(1)
    expect(busy()).toBe(true)
    expect(attr()).toBe(true)

    releaseChromeBusy(1)
    expect(busy()).toBe(true) // still within the tail

    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
    expect(attr()).toBe(false)
  })

  it('stays quiet until the LAST of several pointers lifts', async () => {
    markChromeBusy(1)
    markChromeBusy(2)
    releaseChromeBusy(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(true)

    releaseChromeBusy(2)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
  })

  // The reason this tracks ids instead of counting: a release over a widget's
  // cross-origin iframe never reaches this window, so pointerups DO go missing.
  it('recovers when a pointerup is lost, without waiting out the ceiling', async () => {
    markChromeBusy(7)
    // ...pointerup never arrives. Pressing again with the same id is enough.
    markChromeBusy(7)
    releaseChromeBusy(7)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
  })

  // The converse of the recovery cases below, and the one that actually matters: a
  // gesture still in progress must not un-quiet under it. The ceiling used to be
  // anchored to the FIRST event, so a long drag animated through its own back half.
  it('stays quiet through a gesture longer than the ceiling', async () => {
    markChromeBusy(1)
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(1_100)
      refreshChromeBusy(1) // the pointer is still down and still moving
    }
    expect(busy()).toBe(true)

    releaseChromeBusy(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
  })

  // Typing cadence, not one key per second: the gap has to stay under TAIL_MS or the
  // chrome is *supposed* to come back between keys. What must not happen is the CEILING
  // expiring mid-burst — it used to, every 10s, blinking the glow back while typing.
  it('keeps a sustained typing burst quiet past the ceiling', async () => {
    for (let i = 0; i < 100; i++) { // 100 keys x 150ms = 15s, well past MAX_QUIET_MS
      markChromeBusy()
      await vi.advanceTimersByTimeAsync(150)
      expect(busy(), `keystroke ${i}`).toBe(true)
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
  })

  it('comes back between keys typed slower than the tail', async () => {
    markChromeBusy()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(busy()).toBe(false)
  })

  // A pointermove with nothing pressed must not quiet anything: there would be no
  // pointerup to end it.
  it('ignores a hover — refresh never adds a pointer', async () => {
    refreshChromeBusy(99)
    expect(busy()).toBe(false)
  })

  it('backstops a lost pointerup with the hard ceiling', async () => {
    markChromeBusy(3)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(busy()).toBe(true)

    await vi.advanceTimersByTimeAsync(6_000)
    expect(busy()).toBe(false)
  })

  it('a hidden tab and a blurred window end the gesture outright', async () => {
    markChromeBusy(1)
    window.dispatchEvent(new Event('blur'))
    expect(busy()).toBe(true) // no listeners installed yet

    const stop = installChromeBusyListeners()
    markChromeBusy(1)
    expect(busy()).toBe(true)
    window.dispatchEvent(new Event('blur'))
    expect(busy()).toBe(false)
    stop()
  })

  // Typing is one of the symptoms this is meant to help, so a keystroke burst must not
  // re-set the attribute per key: each toggle invalidates every selector keyed off it.
  it('sets the attribute once across a burst of discrete input', async () => {
    const stop = installChromeBusyListeners()
    const root = document.documentElement
    const spy = vi.spyOn(root, 'setAttribute')

    for (let i = 0; i < 10; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

    expect(spy.mock.calls.filter((c) => c[0] === 'data-nexow-busy')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
    spy.mockRestore()
    stop()
  })

  it('a discrete input releases on its own — no pointerup to wait for', async () => {
    markChromeBusy()
    expect(busy()).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(busy()).toBe(false)
  })
})

// The idle clock: decorations park after a stretch without input and wake on the first.
describe('chrome idle clock', () => {
  it('marks the document idle after the wait and wakes on input', async () => {
    const stop = installChromeBusyListeners()
    try {
      expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(false)
      vi.advanceTimersByTime(8_000)
      expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(true)
      window.dispatchEvent(new Event('wheel'))
      expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(false)
      vi.advanceTimersByTime(7_000)
      expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(false)
      vi.advanceTimersByTime(1_100)
      expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(true)
    } finally {
      stop()
    }
    expect(document.documentElement.hasAttribute('data-nexow-idle')).toBe(false)
  })

  // A pointermove used to wake decorations only once they had already parked, so the
  // idle clock started at load (or at the last click) could still expire while the
  // pointer was moving. Hovering has to keep pushing that deadline out.
  it('a hover keeps the decorations awake past the idle wait', async () => {
    const stop = installChromeBusyListeners()
    try {
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(1_000)
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1 }))
        expect(document.documentElement.hasAttribute('data-nexow-idle'), `move ${i}`).toBe(false)
      }
    } finally {
      stop()
    }
  })
})

describe('whenChromeQuiet', () => {
  it('resolves after the quiet period, restarted by every input', async () => {
    const done = vi.fn()
    void whenChromeQuiet(1000).then(done)
    await vi.advanceTimersByTimeAsync(700)
    markChromeBusy() // an input: the wait starts over
    await vi.advanceTimersByTimeAsync(700)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(400)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('gives up at the deadline under constant input', async () => {
    const done = vi.fn()
    void whenChromeQuiet(1000, 3000).then(done)
    for (let i = 0; i < 10; i++) { markChromeBusy(); await vi.advanceTimersByTimeAsync(500) }
    expect(done).toHaveBeenCalledTimes(1)
  })
})
