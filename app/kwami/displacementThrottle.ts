// Caps how often the Kwami blob re-shapes its surface, without touching how often it
// spins or draws.
//
// WHY. kwami's BlobXyz re-displaces every vertex of the mesh on the CPU, on the main
// thread, every animation frame (simplex noise per vertex, then normals). Measured
// with rendering stubbed out: ~11ms a frame at the panel's default 160 segments —
// most of a 60Hz frame budget, every frame, for as long as the panel is open. That
// is the floor under every other interaction in the app while Kwami is visible.
//
// HOW. In the library's loop (kwami 2.1.1, BlobXyz.startAnimation) the displacement
// is gated on ONE call: `const analyser = this.options.audio.getAnalyser(); if
// (analyser) { animateBlobXyz(...) } else { spin only }`. Nothing else calls
// getAnalyser on the blob path. So wrapping that one method on our Avatar's
// KwamiAudio instance — answering null between displacement ticks — skips the
// expensive half of the frame while the spin, the draw and the touch/think timers
// keep running at the display's rate. The displacement reads `performance.now()`,
// so a skipped frame costs no motion, only resolution in time: the surface flows at
// 30Hz while the blob still turns at 60. When the analyser IS returned, the idle
// spin step is the same 1× the null branch uses, so throttling does not change the
// spin speed.
//
// If a future kwami version stops gating on getAnalyser, this degrades to a no-op
// (every frame displaces) — it can never freeze the blob, because the wrapper always
// hands the real analyser back at least once per tick.
//
// Pure (no `kwami`, no `three`), so it is unit-tested directly.

import type { Vec3 } from '~/kwami/blobConfig'

export interface AnalyserSource<T> {
  getAnalyser(): T | null
}

/** Idle surface rate. Slow noise (the default flows at 1) shows no steps at 30Hz. */
export const IDLE_DISPLACEMENT_HZ = 30
/** Fast-flowing looks (RGB Pulse flows at 9–14) step visibly at 30Hz; give them 60. */
export const FAST_DISPLACEMENT_HZ = 60
/** Flow speed above which a look counts as fast. */
export const FAST_FLOW = 4

/** A frame landing a hair early (vsync jitter) must still count as the next tick. */
const JITTER_MS = 2

/**
 * How often the surface may re-shape, in Hz; 0 means every frame.
 * Voice mode is uncapped: there the surface IS the response to your voice, and
 * every frame of it matters more than the main-thread time it costs.
 */
export function displacementHz(state: { listening: boolean, time: Vec3 }): number {
  if (state.listening) return 0
  const { x, y, z } = state.time
  return Math.max(x, y, z) > FAST_FLOW ? FAST_DISPLACEMENT_HZ : IDLE_DISPLACEMENT_HZ
}

/**
 * Wrap `source.getAnalyser` so it returns null between displacement ticks of at most
 * `maxHz()` per second. `maxHz` is read on every frame, so the cap follows the live
 * state (voice mode, flow speed). Returns the undo.
 */
export function throttleDisplacement<T>(
  source: AnalyserSource<T>,
  maxHz: () => number,
  now: () => number = () => performance.now()
): () => void {
  const original = source.getAnalyser
  let last = Number.NEGATIVE_INFINITY
  source.getAnalyser = function throttledGetAnalyser(this: AnalyserSource<T>) {
    const hz = maxHz()
    const t = now()
    if (hz > 0 && t - last < 1000 / hz - JITTER_MS) return null
    last = t
    return original.call(this)
  }
  return () => {
    source.getAnalyser = original
  }
}
