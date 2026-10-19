// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROGRESS_THROTTLE_MS, createProgressPump, type WidgetBuildProgress } from '~~/server/utils/widgetBuildProgress'
import { createTurnRecorder } from '~/codegen/turnEvents'

// The checkpoint writer must never slow the stream it describes: deltas coalesce to one
// write per throttle window, structural rows write at once, one write is in flight at a
// time, the last change always lands, and nothing lands after stop().
describe('createProgressPump', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function harness(delayMs = 0) {
    const recorder = createTurnRecorder()
    const writes: WidgetBuildProgress[] = []
    const push = vi.fn(async (p: WidgetBuildProgress) => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
      writes.push(p)
    })
    const pump = createProgressPump({ events: () => recorder.events(), push })
    return { recorder, pump, push, writes }
  }

  it('coalesces text deltas to one write per throttle window, carrying the latest text', async () => {
    const { recorder, pump, push, writes } = harness()
    for (const d of ['a', 'b', 'c']) { recorder.text(d); pump.note(false) }
    expect(push).not.toHaveBeenCalled()
    // Nothing written yet this turn: the first checkpoint goes out at once.
    await vi.advanceTimersByTimeAsync(0)
    expect(push).toHaveBeenCalledTimes(1)
    expect(writes[0]!.events).toEqual([expect.objectContaining({ type: 'text', text: 'abc' })])
    expect(typeof writes[0]!.at).toBe('number')
    // Later deltas wait for the window to pass since that write, however many arrive.
    for (const d of ['d', 'e']) { recorder.text(d); pump.note(false) }
    await vi.advanceTimersByTimeAsync(PROGRESS_THROTTLE_MS - 10)
    expect(push).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(push).toHaveBeenCalledTimes(2)
    expect(writes[1]!.events).toEqual([expect.objectContaining({ text: 'abcde' })])
  })

  it('writes a structural row immediately and cancels a pending delta flush', async () => {
    const { recorder, pump, push, writes } = harness()
    recorder.text('hi'); pump.note(false)
    recorder.toolStart({ id: 't1', name: 'read_file', input: { path: 'index.js' } }); pump.note(true)
    expect(push).toHaveBeenCalledTimes(1)
    expect(writes[0]!.events.map((e) => e.type)).toEqual(['text', 'tool'])
    await vi.advanceTimersByTimeAsync(PROGRESS_THROTTLE_MS * 2)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('keeps one write in flight and carries a change made meanwhile into exactly one more', async () => {
    const { recorder, pump, push, writes } = harness(50)
    recorder.toolStart({ id: 't1', name: 'read_file', input: {} }); pump.note(true)
    recorder.toolStart({ id: 't2', name: 'read_file', input: {} }); pump.note(true)
    recorder.toolStart({ id: 't3', name: 'read_file', input: {} }); pump.note(true)
    expect(push).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60)
    expect(push).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60)
    expect(writes[1]!.events).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(200)
    expect(push).toHaveBeenCalledTimes(2)
  })

  it('flush() writes what is pending now; stop() ends all writes', async () => {
    const { recorder, pump, push } = harness()
    recorder.text('partial'); pump.note(false)
    await pump.flush()
    expect(push).toHaveBeenCalledTimes(1)
    pump.stop()
    recorder.toolStart({ id: 't1', name: 'read_file', input: {} }); pump.note(true)
    recorder.text('more'); pump.note(false)
    await vi.advanceTimersByTimeAsync(PROGRESS_THROTTLE_MS * 2)
    await pump.flush()
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('a failing writer never surfaces', async () => {
    const recorder = createTurnRecorder()
    const pump = createProgressPump({ events: () => recorder.events(), push: async () => { throw new Error('db down') } })
    recorder.toolStart({ id: 't1', name: 'read_file', input: {} })
    pump.note(true)
    await expect(pump.flush()).resolves.toBeUndefined()
  })
})
