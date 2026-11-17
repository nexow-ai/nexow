// @vitest-environment happy-dom
//
// The widget render queue. A screen full of widgets used to build every sandboxed
// iframe in the same tick — the same total work, done in a way that leaves the main
// thread with no gaps for input or paint. The queue admits a few at a time and moves
// on when a widget reports that it has painted.
//
// What must never break: a widget that is admitted keeps its slot, and a widget that
// is waiting always gets one — a blank box is much worse than a slow one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  holdWidgetMounts,
  requestWidgetMount,
  settleWidgetMount,
  pendingWidgetMounts,
  __resetWidgetMountQueue
} from '~/widgets/mountQueue'
import { __resetBootGate, trackBootWidget } from '~/widgets/bootGate'

beforeEach(() => {
  vi.useFakeTimers()
  __resetWidgetMountQueue(2)
})

afterEach(() => {
  __resetBootGate()
  __resetWidgetMountQueue()
  vi.useRealTimers()
})

/** Ask for a slot and record whether it was granted. */
function ask(key: string, priority = 0) {
  const state = { granted: false }
  const cancel = requestWidgetMount(key, () => { state.granted = true }, () => priority)
  return { state, cancel }
}

describe('widget mount queue', () => {
  it('admits the first immediately, the budget one slice at a time, and holds the rest', async () => {
    const a = ask('a')
    const b = ask('b')
    const c = ask('c')

    expect(a.state.granted).toBe(true)
    // The second slot is free but lands on the next slice: one sandbox per task.
    expect(b.state.granted).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(b.state.granted).toBe(true)
    expect(c.state.granted).toBe(false)
    expect(pendingWidgetMounts()).toBe(1)
  })

  it('hands the slot to the next widget when one reports it has painted', async () => {
    ask('a')
    ask('b')
    const c = ask('c')

    settleWidgetMount('a')
    await vi.advanceTimersByTimeAsync(200)

    expect(c.state.granted).toBe(true)
    expect(pendingWidgetMounts()).toBe(0)
  })

  it('releases a wedged widget on its deadline so the queue cannot stall', async () => {
    ask('a')
    ask('b')
    const c = ask('c')

    // Neither 'a' nor 'b' ever reports back — a boot hung on a top-level await, a CDN
    // that never answers, a frame swapped mid-handshake.
    await vi.advanceTimersByTimeAsync(2_000)

    expect(c.state.granted).toBe(true)
  })

  it('serves the visible screen first', async () => {
    ask('front-a')
    ask('front-b')
    const background = ask('background', 1)
    const foreground = ask('foreground', 0)

    settleWidgetMount('front-a')
    await vi.advanceTimersByTimeAsync(200)

    expect(foreground.state.granted).toBe(true)
    expect(background.state.granted).toBe(false)
  })

  it('a grant is sticky — settling never revokes a runtime', async () => {
    const a = ask('a')
    settleWidgetMount('a')
    await vi.advanceTimersByTimeAsync(200)
    expect(a.state.granted).toBe(true)
  })

  it('withdraws an ungranted request when its host unmounts', async () => {
    ask('a')
    ask('b')
    const c = ask('c')
    const d = ask('d')

    c.cancel()
    settleWidgetMount('a')
    await vi.advanceTimersByTimeAsync(200)

    expect(c.state.granted).toBe(false)
    expect(d.state.granted).toBe(true)
    expect(pendingWidgetMounts()).toBe(0)
  })

  // The canvas box and the Stats tab's live preview are two runtimes for ONE widget id.
  it('tracks two runtimes of the same widget as two separate holders', async () => {
    const canvas = ask('same-widget')
    const statsTab = ask('same-widget')
    const other = ask('other')

    expect(canvas.state.granted).toBe(true)
    // Asked in the same task: the second holder lands on the next slice.
    await vi.advanceTimersByTimeAsync(100)
    expect(statsTab.state.granted).toBe(true)
    expect(other.state.granted).toBe(false)

    // One boot report settles both — they run the same document.
    settleWidgetMount('same-widget')
    await vi.advanceTimersByTimeAsync(200)

    expect(other.state.granted).toBe(true)
  })

  it('gives the slot back when a granted host unmounts mid-boot', async () => {
    const a = ask('a')
    ask('b')
    const c = ask('c')

    a.cancel()
    await vi.advanceTimersByTimeAsync(200)

    expect(c.state.granted).toBe(true)
  })
})

describe('holdWidgetMounts', () => {
  it('grants nothing while a slide holds the queue, then drains when the hold ends', async () => {
    __resetWidgetMountQueue(2)
    holdWidgetMounts(500)
    const a = ask('a')
    expect(a.state.granted).toBe(false)
    await vi.advanceTimersByTimeAsync(300)
    expect(a.state.granted).toBe(false)
    await vi.advanceTimersByTimeAsync(300)
    expect(a.state.granted).toBe(true)
  })

  it('doubles the budget and drains on the next macrotask while the boot gate is open', async () => {
    trackBootWidget() // opens the gate: the first screen is booting
    const all = ['a', 'b', 'c', 'd', 'e'].map((k) => ask(k))
    expect(all.filter((x) => x.state.granted)).toHaveLength(1)
    // 1ms of fake time, far under the 50ms idle slice the steady state would wait for
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1)
    // limit 2 -> boosted to 4, and nothing needs an idle slice to get there
    expect(all.filter((x) => x.state.granted)).toHaveLength(4)
    expect(pendingWidgetMounts()).toBe(1)
  })
})
