// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushForAck } from '~/widgets/chatHelpers'

// Seen on x-dev: a new widget's build was never acked because the whole-outbox flush kept
// finding writes that arrived while it ran, so the server re-ran the finished turn.

afterEach(() => { vi.useRealTimers() })

describe('flushForAck', () => {
  it('acks as soon as the widget is on the server', async () => {
    const flush = vi.fn(async () => true)
    expect(await flushForAck(flush)).toBe(true)
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('gives a flush that raced a late write another go', async () => {
    vi.useFakeTimers()
    const flush = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(true)
    const run = flushForAck(flush, 3, 1_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await run).toBe(true)
    expect(flush).toHaveBeenCalledTimes(3)
  })

  it('does not ack what never reached the server', async () => {
    vi.useFakeTimers()
    const flush = vi.fn(async () => false)
    const run = flushForAck(flush, 3, 1_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await run).toBe(false)
    expect(flush).toHaveBeenCalledTimes(3)
  })
})
