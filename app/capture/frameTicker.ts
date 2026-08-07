// The clock that drives the recording compositor.
//
// `requestAnimationFrame` is the obvious choice and it is the wrong one. Browsers
// throttle rAF to roughly 1 Hz in a hidden tab, and `canvas.captureStream()` only
// emits when the canvas changes — so the moment the user switches tabs to look
// something up, the video freezes on a single frame while the AudioContext (which
// is NOT throttled) carries on. You get a still image with ten minutes of
// narration over it, which is the most likely way this feature would fail in real
// use and the least likely to be caught in testing.
//
// A `setInterval` inside a Worker is not throttled the same way, so that is the
// primary clock: the worker posts a tick, the main thread draws and hands the
// frame to the capture track. The worker is built from a Blob URL rather than a
// separate entry point so it needs no bundler configuration and cannot go missing
// at runtime.
//
// rAF remains the fallback for engines where a Worker can't be constructed, which
// is strictly better than nothing: a visible tab behaves identically either way.

const WORKER_SOURCE = `
let id = null
onmessage = (e) => {
  if (e.data && e.data.stop) { if (id !== null) clearInterval(id); id = null; return }
  if (id !== null) clearInterval(id)
  id = setInterval(() => postMessage(0), e.data.intervalMs)
}
`

export interface FrameTicker {
  /** How the ticks are being produced — surfaced so tests and logs can tell. */
  readonly kind: 'worker' | 'raf'
  stop: () => void
}

/**
 * Call `onTick` about `fps` times a second until the returned ticker is stopped.
 * `onTick` must be cheap: it runs on the main thread, once per recorded frame.
 */
export function startFrameTicker(fps: number, onTick: () => void): FrameTicker {
  const intervalMs = Math.max(1, Math.round(1000 / Math.max(1, fps)))

  if (typeof Worker === 'function' && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
      const worker = new Worker(url)
      // The worker holds its own copy of the source once constructed; releasing
      // the URL immediately keeps us from leaking one per recording.
      URL.revokeObjectURL(url)
      worker.onmessage = () => onTick()
      worker.postMessage({ intervalMs })
      let stopped = false
      return {
        kind: 'worker',
        stop() {
          if (stopped) return
          stopped = true
          try {
            worker.postMessage({ stop: true })
          } catch {
            // Already gone.
          }
          worker.terminate()
        }
      }
    } catch {
      // Blocked Worker construction (rare, but a hardened environment can do it).
      // Fall through to rAF.
    }
  }

  let handle = 0
  let stopped = false
  const step = () => {
    if (stopped) return
    onTick()
    handle = requestAnimationFrame(step)
  }
  handle = requestAnimationFrame(step)
  return {
    kind: 'raf',
    stop() {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(handle)
    }
  }
}
