// @vitest-environment node
//
// The Kwami blob re-shapes its whole mesh on the main thread every frame (~11ms at
// 160 segments). The throttle answers null from getAnalyser between ticks — the one
// call kwami's loop gates that work on — so the surface re-shapes at a capped rate
// while the spin and the draw keep the display's. These pin the cadence it produces
// on real display rates, and that it can never starve the blob.
import { describe, it, expect } from 'vitest'
import { DISPLACEMENT_HZ, displacementCap, throttleDisplacement } from '~/kwami/displacementThrottle'

const ANALYSER = { fft: true }

/** Drive the wrapped getAnalyser like the library's rAF loop would, frame by frame. */
function run(frameMs: number, frames: number, hz: () => number, jitter: (i: number) => number = () => 0) {
  const source = { calls: 0, getAnalyser() { this.calls++; return ANALYSER } }
  let t = 1000
  const undo = throttleDisplacement(source, hz, () => t)
  const displaced: number[] = []
  for (let i = 0; i < frames; i++) {
    t = 1000 + i * frameMs + jitter(i)
    if (source.getAnalyser() === ANALYSER) displaced.push(i)
  }
  return { displaced, source, undo }
}

describe('throttleDisplacement', () => {
  it('re-shapes every other frame on a 60Hz display at the 30Hz idle cap', () => {
    const { displaced } = run(1000 / 60, 60, () => 30)
    expect(displaced.length).toBe(30)
    expect(displaced.slice(0, 4)).toEqual([0, 2, 4, 6])
  })

  it('caps a 120Hz display too — that is where the CPU cost doubled', () => {
    expect(run(1000 / 120, 120, () => 30).displaced.length).toBe(30)
    expect(run(1000 / 120, 120, () => 60).displaced.length).toBe(60)
  })

  it('is not thrown off by vsync jitter: a frame a hair early still counts', () => {
    // ±1.5ms around a 60Hz cadence must still give one re-shape per two frames.
    const { displaced } = run(1000 / 60, 120, () => 30, i => (i % 2 ? -1.5 : 1.5))
    expect(displaced.length).toBe(60)
  })

  it('passes every frame through when the cap is 0', () => {
    expect(run(1000 / 60, 60, () => 0).displaced.length).toBe(60)
  })

  it('follows the live cap from frame to frame', () => {
    let hz = 30
    const source = { getAnalyser: () => ANALYSER }
    let t = 0
    throttleDisplacement(source, () => hz, () => t)
    const at = (ms: number) => { t = ms; return source.getAnalyser() === ANALYSER }
    expect(at(0)).toBe(true)
    expect(at(16.7)).toBe(false)
    hz = 0 // the caller lifted the cap
    expect(at(33.4)).toBe(true)
    expect(at(50.1)).toBe(true)
  })

  it('calls the real getAnalyser, on its own object, only on displacing frames', () => {
    const { source, displaced } = run(1000 / 60, 10, () => 30)
    expect(source.calls).toBe(displaced.length)
  })

  it('undoes itself', () => {
    const { source, undo } = run(1000 / 60, 3, () => 30)
    undo()
    const before = source.calls
    source.getAnalyser()
    source.getAnalyser()
    expect(source.calls).toBe(before + 2)
  })
})

describe('DISPLACEMENT_HZ', () => {
  it('re-shapes at 30Hz — every other frame at 60, every fourth at 120', () => {
    expect(DISPLACEMENT_HZ).toBe(30)
    expect(run(1000 / 60, 60, () => DISPLACEMENT_HZ).displaced.length).toBe(30)
    expect(run(1000 / 120, 120, () => DISPLACEMENT_HZ).displaced.length).toBe(30)
  })
})

describe('displacementCap', () => {
  it('caps kwami 2.1.1, which re-shapes on the main thread and has no way to say otherwise', () => {
    expect(displacementCap({})).toBe(DISPLACEMENT_HZ)
    expect(displacementCap(null)).toBe(DISPLACEMENT_HZ)
  })

  it('lifts the cap for a kwami that re-shapes in a worker', () => {
    expect(displacementCap({ isDisplacementOffMainThread: () => true })).toBe(0)
  })

  it('puts the cap back the moment that worker falls back to the main thread', () => {
    let offThread = true
    const blob = { isDisplacementOffMainThread: () => offThread }
    expect(displacementCap(blob)).toBe(0)
    offThread = false
    expect(displacementCap(blob)).toBe(DISPLACEMENT_HZ)
  })
})
