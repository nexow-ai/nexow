// @vitest-environment happy-dom
//
// The gate that keeps the boot splash up until the first screen's widgets have
// actually painted. The behaviour that matters is the EXITS: the splash must always
// come down, so every way out of the wait is on a clock, and the normal way out is
// the widgets themselves reporting in.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  trackBootWidget,
  whenBootWidgetsSettled,
  onBootWidgetProgress,
  releaseBootGate,
  rearmBootGate,
  bootGateState,
  __resetBootGate
} from '~/widgets/bootGate'

beforeEach(() => {
  vi.useFakeTimers()
  __resetBootGate()
})

afterEach(() => {
  __resetBootGate()
  vi.useRealTimers()
})

describe('the widget boot gate', () => {
  it('holds until every registered widget has painted, then settles', async () => {
    const a = trackBootWidget()
    const b = trackBootWidget()
    const wait = whenBootWidgetsSettled()

    a()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(bootGateState().phase).toBe('open') // b is still booting

    b()
    await vi.advanceTimersByTimeAsync(300)
    await expect(wait).resolves.toEqual({ total: 2, done: 2, reason: 'settled' })
  })

  it('gives a screen whose runtimes have not registered yet time to arrive', async () => {
    // The splash can start waiting the moment the boot reports 'ready', which is a
    // tick or two before the workspace renders its first widget box. Closing on the
    // short beat there would answer "no widgets" for a screen full of them.
    const wait = whenBootWidgetsSettled()
    await vi.advanceTimersByTimeAsync(400)
    expect(bootGateState().phase).toBe('open')

    const w = trackBootWidget()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(bootGateState().phase).toBe('open')

    w()
    await vi.advanceTimersByTimeAsync(300)
    await expect(wait).resolves.toMatchObject({ total: 1, done: 1, reason: 'settled' })
  })

  it('resolves an empty screen on its own', async () => {
    const wait = whenBootWidgetsSettled()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(wait).resolves.toEqual({ total: 0, done: 0, reason: 'settled' })
  })

  it('stops waiting for a straggler instead of holding the app hostage', async () => {
    const a = trackBootWidget()
    trackBootWidget() // a widget on a feed that never answers
    const wait = whenBootWidgetsSettled()

    a()
    await vi.advanceTimersByTimeAsync(3_400)
    expect(bootGateState().phase).toBe('open') // the stall window is still open

    await vi.advanceTimersByTimeAsync(200)
    await expect(wait).resolves.toEqual({ total: 2, done: 1, reason: 'stalled' })
  })

  it('has a hard ceiling that trickling progress cannot extend', async () => {
    const wait = whenBootWidgetsSettled()
    // A screen that keeps admitting widgets (the render queue drip-feeds them) pushes
    // the stall deadline forward forever — the cap is what bounds the whole wait.
    for (let i = 0; i < 6; i++) {
      trackBootWidget()
      await vi.advanceTimersByTimeAsync(2_000)
    }
    await expect(wait).resolves.toMatchObject({ reason: 'timeout', done: 0 })
  })

  it('reports how many of the screen are up, for the progress bar', async () => {
    const seen: [number, number][] = []
    const a = trackBootWidget()
    trackBootWidget()
    // Subscribing late still learns where the screen is: the splash only starts
    // watching once the workspace has painted, by which time the boxes have all
    // registered and some have already handed over.
    const stop = onBootWidgetProgress((done, total) => seen.push([done, total]))
    a()
    expect(seen).toEqual([[0, 2], [1, 2]])
    stop()
  })

  it('is inert for every mount after the boot', async () => {
    releaseBootGate()
    const settle = trackBootWidget()
    settle()
    expect(bootGateState()).toMatchObject({ phase: 'closed', total: 0 })
    await expect(whenBootWidgetsSettled()).resolves.toMatchObject({ reason: 'skipped' })
  })

  it('re-arms for the boot that follows a sign-in at the auth wall', async () => {
    // The wall releases the gate to dismiss its own splash. The sign-in after it is a
    // full boot — a closed gate would hand that user the empty-boxes reveal.
    releaseBootGate()
    const stale = whenBootWidgetsSettled()
    rearmBootGate()
    await expect(stale).resolves.toBeDefined() // nobody is left waiting on a dead gate

    const w = trackBootWidget()
    const wait = whenBootWidgetsSettled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(bootGateState().phase).toBe('open')
    w()
    await vi.advanceTimersByTimeAsync(300)
    await expect(wait).resolves.toMatchObject({ total: 1, done: 1, reason: 'settled' })
  })

  it('resolves a wait that is already in flight when the next boot re-arms', async () => {
    trackBootWidget()
    const wait = whenBootWidgetsSettled()
    rearmBootGate()
    await expect(wait).resolves.toMatchObject({ reason: 'skipped' })
  })

  it('does not count a widget box that goes away before it painted', async () => {
    const a = trackBootWidget()
    const wait = whenBootWidgetsSettled()
    a() // unmounted mid-boot: the runtime calls the same settle callback
    a() // idempotent — a box cannot settle twice
    await vi.advanceTimersByTimeAsync(300)
    await expect(wait).resolves.toEqual({ total: 1, done: 1, reason: 'settled' })
  })
})
