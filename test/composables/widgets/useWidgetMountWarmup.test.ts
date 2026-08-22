// Default nuxt environment: import.meta.client is true, which is the branch
// that actually joins the shared warm-up queue.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useWidgetMountWarmup, __resetWidgetMountWarmup } from '~/composables/widgets/useWidgetsActive'

beforeEach(() => {
  __resetWidgetMountWarmup()
  // Force the setTimeout deadline path so fake timers own the drain.
  vi.stubGlobal('requestIdleCallback', undefined)
  vi.useFakeTimers()
})

afterEach(() => {
  __resetWidgetMountWarmup()
  vi.useRealTimers()
})

describe('useWidgetMountWarmup', () => {
  it('marks off-workspace canvases warm immediately so they do not consume a slice', () => {
    const off = useWidgetMountWarmup(false)
    const visible = useWidgetMountWarmup(true)

    expect(off.value).toBe(true)
    expect(visible.value).toBe(false)

    vi.advanceTimersByTime(2_000)
    expect(visible.value).toBe(true)
  })

  it('releases a visible-workspace screen on the first idle slice even when off-workspace canvases mounted first', () => {
    useWidgetMountWarmup(false)
    useWidgetMountWarmup(false)
    const visibleOffscreen = useWidgetMountWarmup(true)

    expect(visibleOffscreen.value).toBe(false)
    vi.advanceTimersByTime(2_000)
    expect(visibleOffscreen.value).toBe(true)
  })
})
