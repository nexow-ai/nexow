// Ctrl+wheel steps the UI zoom, but a wheel burst must not queue a relayout per event:
// one step at once, then at most one per window (see WHEEL_STEP_WINDOW_MS). Its own file
// because the gesture listeners bind once per module instance.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import { __resetUiZoomForTests, useUiZoom } from '~/composables/settings/useUiZoom'

// happy-dom's WheelEvent extends UIEvent, so the modifier has to be set by hand.
const wheel = (deltaY: number) => {
  const ev = new WheelEvent('wheel', { deltaY, cancelable: true, bubbles: true })
  Object.defineProperty(ev, 'ctrlKey', { value: true })
  window.dispatchEvent(ev)
}

describe('useUiZoom wheel throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    __resetPersistedStateBindingsForTests()
    __resetUiZoomForTests()
    localStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('collapses a flick of twelve events into a few steps', () => {
    const { zoom } = useUiZoom()
    expect(zoom.value).toBe(1)

    wheel(-120)
    expect(zoom.value).toBe(1.1) // the first event steps at once

    for (let i = 0; i < 11; i++) {
      vi.advanceTimersByTime(30)
      wheel(-120)
    }
    // 330ms in: one window has elapsed, so exactly one more step has landed.
    expect(zoom.value).toBe(1.2)

    vi.advanceTimersByTime(1000)
    // The events after the second step collapse into a third; then the burst is over.
    expect(zoom.value).toBe(1.3)
  })

  it('steps in the direction of the latest event in the window', () => {
    // The zoom state outlives the previous case (it is app state); work from where it is.
    const { zoom } = useUiZoom()
    const start = zoom.value
    wheel(-120)
    expect(zoom.value).toBeCloseTo(start + 0.1, 5)
    vi.advanceTimersByTime(20)
    wheel(-120)
    vi.advanceTimersByTime(20)
    wheel(120) // the user reversed inside the window
    vi.advanceTimersByTime(300)
    expect(zoom.value).toBeCloseTo(start, 5)
  })

  it('leaves Ctrl+wheel alone on a surface that zooms itself', () => {
    const { zoom } = useUiZoom()
    const start = zoom.value
    const stage = document.createElement('div')
    stage.setAttribute('data-no-ui-zoom', '')
    const inner = document.createElement('canvas')
    stage.appendChild(inner)
    document.body.appendChild(stage)
    const ev = new WheelEvent('wheel', { deltaY: -120, cancelable: true, bubbles: true })
    Object.defineProperty(ev, 'ctrlKey', { value: true })
    inner.dispatchEvent(ev)
    vi.advanceTimersByTime(500)
    expect(zoom.value).toBe(start)
    stage.remove()
  })
})
