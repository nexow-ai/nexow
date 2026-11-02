// Derived performance statistics for Settings → Performance. Built from the same
// AppStatsSample ring the live charts plot — averages and tails over the
// visible window, plus a one-shot boot/navigation readout.

import type { AppStatsSample } from './appStats'
import { avg, maxOf, minOf, percentile, sum } from './statsMath'

export interface AppPerfSummary {
  samples: number
  cpuAvg: number | null
  cpuP50: number | null
  cpuP95: number | null
  cpuMax: number | null
  fpsAvg: number | null
  fpsMin: number | null
  frameMaxMs: number | null
  hitchCount: number
  loopLagAvg: number | null
  loopLagP95: number | null
  longTaskMs: number
  longTaskSharePct: number | null
  heapPeak: number | null
  heapDelta: number | null
  domPeak: number | null
  netReqs: number
  netInBytes: number
  netFetchReqs: number
  netScriptReqs: number
  netAssetReqs: number
  netCacheHits: number
  netAvgRate: number | null
  hiddenPct: number | null
}

/** Frame gap above this is counted as a hitch (one dropped frame at 60fps). */
const HITCH_MS = 50

export function summarizeAppPerf(samples: AppStatsSample[]): AppPerfSummary {
  const cpu = samples.map((s) => s.cpuPct)
  const fps = samples.map((s) => s.fps).filter((v): v is number => v !== null)
  const frames = samples.map((s) => s.frameMaxMs).filter((v): v is number => v !== null)
  const lag = samples.map((s) => s.loopLagMs)
  const heaps = samples.map((s) => s.heapBytes).filter((v): v is number => v !== null)
  const doms = samples.map((s) => s.domNodes)
  const longTasks = samples.map((s) => s.longTaskMs).filter((v): v is number => v !== null)
  const winMs = sum(samples.map((s) => s.winMs))
  const netIn = sum(samples.map((s) => s.netInBytes))
  const hiddenN = samples.filter((s) => s.hidden).length

  return {
    samples: samples.length,
    cpuAvg: avg(cpu),
    cpuP50: percentile(cpu, 50),
    cpuP95: percentile(cpu, 95),
    cpuMax: maxOf(cpu),
    fpsAvg: avg(fps),
    fpsMin: minOf(fps),
    frameMaxMs: maxOf(frames),
    hitchCount: frames.filter((v) => v >= HITCH_MS).length,
    loopLagAvg: avg(lag),
    loopLagP95: percentile(lag, 95),
    longTaskMs: sum(longTasks),
    longTaskSharePct: winMs > 0 && longTasks.length ? Math.min(100, (sum(longTasks) / winMs) * 100) : null,
    heapPeak: maxOf(heaps),
    heapDelta: heaps.length >= 2 ? heaps[heaps.length - 1]! - heaps[0]! : null,
    domPeak: maxOf(doms),
    netReqs: sum(samples.map((s) => s.netReqs)),
    netInBytes: netIn,
    netFetchReqs: sum(samples.map((s) => s.netFetchReqs)),
    netScriptReqs: sum(samples.map((s) => s.netScriptReqs)),
    netAssetReqs: sum(samples.map((s) => s.netAssetReqs)),
    netCacheHits: sum(samples.map((s) => s.netCacheHits)),
    netAvgRate: winMs > 0 ? (netIn / winMs) * 1000 : null,
    hiddenPct: samples.length ? (hiddenN / samples.length) * 100 : null
  }
}

export interface BootPerf {
  ttfbMs: number | null
  dclMs: number | null
  loadMs: number | null
  fcpMs: number | null
}

function finiteOrNull(n: number): number | null {
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Navigation + paint timings for this page load. One-shot; nulls where the
 *  browser didn't record them (or the entry is still 0 because load hasn't
 *  finished). */
export function readBootPerf(): BootPerf {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return { ttfbMs: null, dclMs: null, loadMs: null, fcpMs: null }
  }
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  let ttfbMs: number | null = null
  let dclMs: number | null = null
  let loadMs: number | null = null
  if (nav) {
    ttfbMs = finiteOrNull(nav.responseStart - nav.requestStart)
    dclMs = finiteOrNull(nav.domContentLoadedEventEnd - nav.startTime)
    loadMs = finiteOrNull(nav.loadEventEnd - nav.startTime)
  }
  let fcpMs: number | null = null
  try {
    const paints = performance.getEntriesByType('paint')
    const fcp = paints.find((p) => p.name === 'first-contentful-paint')
    if (fcp) fcpMs = finiteOrNull(fcp.startTime)
  }
  catch { /* paint timing not exposed */ }
  return { ttfbMs, dclMs, loadMs, fcpMs }
}
