// The host half of ctx.glance: a bad payload rejects in the widget, a burst of
// set() calls becomes one request carrying the last one, and a repeat of what
// was already sent costs nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlancePublisher } from '~/widgets/glancePublisher'
import type { Glance } from '~/native/glanceContract'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function publisher(send = vi.fn(async (_g: Glance | null) => {})) {
  const onError = vi.fn()
  return { p: createGlancePublisher({ send, onError, delayMs: 1000, now: () => 5 }), send, onError }
}

describe('createGlancePublisher', () => {
  it('rejects what no template can draw, and sends nothing', async () => {
    const { p, send } = publisher()
    await expect(p.set({ template: 'nope' })).rejects.toThrow(/template must be one of/)
    vi.advanceTimersByTime(5000)
    expect(send).not.toHaveBeenCalled()
  })

  it('sends only the last of a burst, once', async () => {
    const { p, send } = publisher()
    for (let i = 1; i <= 10; i++) await p.set({ template: 'metric', value: i })
    expect(send).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toMatchObject({ template: 'metric', value: '10', updatedAt: 5 })
  })

  it('skips a repeat of what was sent, but sends a clear', async () => {
    const { p, send } = publisher()
    await p.set({ template: 'metric', value: 1 })
    vi.advanceTimersByTime(1000)
    await p.set({ template: 'metric', value: 1 })
    vi.advanceTimersByTime(1000)
    expect(send).toHaveBeenCalledTimes(1)
    await p.clear()
    vi.advanceTimersByTime(1000)
    expect(send).toHaveBeenLastCalledWith(null)
  })

  it('retries an identical set after a failed send, and reports the failure', async () => {
    const send = vi.fn(async (_g: Glance | null) => {
      throw new Error('offline')
    })
    const { p, onError } = publisher(send)
    await p.set({ template: 'metric', value: 1 })
    vi.advanceTimersByTime(1000)
    await vi.runAllTimersAsync()
    expect(onError).toHaveBeenCalledTimes(1)
    await p.set({ template: 'metric', value: 1 })
    vi.advanceTimersByTime(1000)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('drops what is queued when cancelled', async () => {
    const { p, send } = publisher()
    await p.set({ template: 'metric', value: 1 })
    p.cancel()
    vi.advanceTimersByTime(5000)
    expect(send).not.toHaveBeenCalled()
  })
})
