// @vitest-environment node
//
// The stall deadline exists for the failure no error frame can reach: a connection
// that black-holes. The socket is never closed and never errors, so read() simply
// never settles — and because the read loop runs inside the `try` whose `finally`
// clears the one-turn-at-a-time lock, a promise that never settles holds that lock
// for the rest of the session. The composer disables itself and send() silently
// no-ops: stuck, with nothing on screen to say so.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { stallGuarded, AI_STREAM_STALL_MS } from '~/codegen/streamWatchdog'
import { AiStreamInterruptedError } from '~/codegen/credits'

afterEach(() => { vi.useRealTimers() })

/** A reader that resolves the given results, then goes silent forever. */
function silentAfter<T>(results: { done: false; value: T }[]) {
  let i = 0
  return {
    cancelled: 0,
    read(): Promise<{ done: false; value: T } | { done: true; value?: undefined }> {
      if (i < results.length) return Promise.resolve(results[i++]!)
      return new Promise(() => {}) // never settles — the black hole
    },
    async cancel() {
      this.cancelled++
    }
  }
}

describe('stallGuarded', () => {
  it('passes chunks through untouched while bytes keep arriving', async () => {
    const guarded = stallGuarded(silentAfter([{ done: false, value: 'a' }, { done: false, value: 'b' }]))
    expect(await guarded.read()).toEqual({ done: false, value: 'a' })
    expect(await guarded.read()).toEqual({ done: false, value: 'b' })
  })

  it('fails a read that never settles, instead of hanging forever', async () => {
    vi.useFakeTimers()
    const guarded = stallGuarded(silentAfter<string>([]))
    const read = guarded.read()
    // One tick short of the window the read is still open — otherwise this test would
    // pass against a guard that rejected immediately.
    await vi.advanceTimersByTimeAsync(AI_STREAM_STALL_MS - 1)
    let settled = false
    void read.then(() => { settled = true }, () => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await expect(read).rejects.toBeInstanceOf(AiStreamInterruptedError)
  })

  it('tears the connection down on expiry — an abandoned reader keeps the route spending', async () => {
    vi.useFakeTimers()
    const src = silentAfter<string>([])
    const guarded = stallGuarded(src)
    // Subscribe BEFORE advancing: the read rejects the moment the timer fires, and a
    // rejection with nothing attached to it yet is reported as unhandled.
    const settled = expect(guarded.read()).rejects.toBeInstanceOf(AiStreamInterruptedError)
    await vi.advanceTimersByTimeAsync(AI_STREAM_STALL_MS)
    await settled
    expect(src.cancelled).toBe(1)
  })

  it('re-arms per read, so a slow-but-alive stream is never killed', async () => {
    vi.useFakeTimers()
    // Two chunks arriving just inside the window each: total elapsed time is well past
    // the deadline, but the stream is never SILENT for longer than it. Bounding total
    // duration instead would cut off a legitimate multi-minute build.
    const guarded = stallGuarded(silentAfter([{ done: false, value: 'a' }, { done: false, value: 'b' }]))
    await vi.advanceTimersByTimeAsync(AI_STREAM_STALL_MS - 1)
    expect(await guarded.read()).toEqual({ done: false, value: 'a' })
    await vi.advanceTimersByTimeAsync(AI_STREAM_STALL_MS - 1)
    expect(await guarded.read()).toEqual({ done: false, value: 'b' })
  })

  it('leaves no timer behind once a read settles', async () => {
    vi.useFakeTimers()
    const guarded = stallGuarded(silentAfter([{ done: false, value: 'a' }]))
    await guarded.read()
    // A leaked deadline would fire later and cancel a body that is already finished.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tolerates a reader with no cancel() (test fakes, older shims)', async () => {
    vi.useFakeTimers()
    const guarded = stallGuarded({ read: () => new Promise<{ done: boolean }>(() => {}) })
    const settled = expect(guarded.read()).rejects.toBeInstanceOf(AiStreamInterruptedError)
    await vi.advanceTimersByTimeAsync(AI_STREAM_STALL_MS)
    await settled
  })

  it('sits above the routes own deadline, so a reachable server always speaks first', () => {
    // CODEGEN_TIMEOUT_MS is 120s: a live route always terminates the turn itself (with a
    // proper in-band error frame). This window only fires when nothing is listening at
    // the other end, so it can never pre-empt a healthy generation.
    expect(AI_STREAM_STALL_MS).toBeGreaterThan(120_000)
  })
})
