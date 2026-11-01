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
// 30Hz while the blob still turns at the display's rate. At rest the spin step is
// the same 1× on both branches, so throttling does not change the spin speed. While
// sound drives the surface (voice mode) the library slows displaced frames' spin to
// 0.4×, and skipped frames turn at 1× — so the spin averages ~0.7× instead of 0.4×
// while you talk: a touch livelier, never jerky at 30/60.
//
// If a future kwami version stops gating on getAnalyser, this degrades to a no-op
// (every frame displaces) — it can never freeze the blob, because the wrapper always
// hands the real analyser back at least once per tick.
//
// Pure (no `kwami`, no `three`), so it is unit-tested directly.

export interface AnalyserSource<T> {
  getAnalyser(): T | null
}

/**
 * How often the surface re-shapes, in Hz — in every state, voice mode and
 * fast-flowing looks included. Measured on an Intel UHD (CML GT2) laptop with the
 * real GPU, panel-sized stage, 160 segments: re-shaping every frame held 36–53fps
 * (idle, voice and fast looks alike) once the machine had any other load; at 30Hz
 * the page held 58–60fps in all three. A blob whose spin and draw stay smooth reads
 * better than one whose surface is smooth while the whole thing stutters.
 */
export const DISPLACEMENT_HZ = 30

/**
 * The cap for one frame. kwami releases that re-shape the surface in a Web Worker report it
 * through `blob.isDisplacementOffMainThread()`; for those the main-thread cost this file
 * exists for is gone, so the cap lifts (0 = every frame) and the surface moves at whatever
 * rate the worker sustains. Read every frame, so a worker that fails later — and drops the
 * blob back onto the main thread — brings the cap straight back. kwami 2.1.1 has no such
 * method, so it stays capped.
 */
export function displacementCap(blob: unknown): number {
  const b = blob as { isDisplacementOffMainThread?: () => boolean } | null | undefined
  return typeof b?.isDisplacementOffMainThread === 'function' && b.isDisplacementOffMainThread()
    ? 0
    : DISPLACEMENT_HZ
}

/** A frame landing a hair early (vsync jitter) must still count as the next tick. */
const JITTER_MS = 2

/**
 * Wrap `source.getAnalyser` so it returns null between displacement ticks of at most
 * `maxHz()` per second (0 = every frame). `maxHz` is read on every frame, so a caller
 * can change the cap live. Returns the undo.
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
