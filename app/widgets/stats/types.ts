// Shared shapes for the widget Stats tab (realtime CPU / memory / network).
//
// A probe is a DELTA since the previous probe, produced half inside the sandbox
// (frame cost, loop lag, DOM/state footprint — the host can't read any of that
// across the opaque-origin boundary) and half on the host (network bytes, which
// only exist bridge-side). A sample is a probe normalized against wall clock; a
// rollup is a persisted per-minute aggregate.

/** Snapshot-and-reset delta returned by bridge.perfProbe(). */
export interface WidgetPerfProbe {
  /** Wall-clock window the delta covers, ms. */
  winMs: number
  /** Total time spent inside the widget's rAF callbacks over the window, ms. */
  rafMs: number
  rafFrames: number
  rafMaxMs: number
  /** Average event-loop overshoot per 500ms tick — SHARED-thread congestion,
   *  not attributable work. */
  loopLagMs: number
  /** usedJSHeapSize — Chromium-only and renderer-wide (app-wide), else null. */
  heapBytes: number | null
  horizontalOverflow?: boolean
  smallTargets?: number
  /** Visible text elements under 3:1 contrast against what is behind them. */
  lowContrast?: number
  /** Visible text elements (chart labels aside) set under 11px. */
  tinyText?: number
  /** A full-bleed opaque background of the opposite brightness to the theme. */
  offThemeBg?: boolean
  rendered?: boolean
  domNodes: number
  stateBytes: number
  /** Element loads (proxied images/media/tiles, CDN imports): count + duration
   *  only — sizes are invisible without timing-allow-origin. */
  resCount: number
  resMs: number
  /** Host-side counters over the same window: every ctx.data call. */
  netReqs: number
  netInBytes: number
  netOutBytes: number
  netLatMs: number | null
  paused: boolean
}

/** One live-view point (in-memory ring, not persisted). */
export interface WidgetStatsSample {
  at: number
  /** Wall-clock window this sample's deltas cover, ms — what turns netInBytes
   *  into a KB/s rate. */
  winMs: number
  /** rafMs / winMs, as a 0-100 share of the window spent in frame work. */
  cpuPct: number
  fps: number | null
  frameAvgMs: number | null
  frameMaxMs: number | null
  loopLagMs: number
  heapBytes: number | null
  domNodes: number
  stateBytes: number
  netReqs: number
  netInBytes: number
  netOutBytes: number
  netLatMs: number | null
  resCount: number
  paused: boolean
}

/** Persisted per-minute aggregate (IndexedDB 'stats' store, device-local). */
export interface WidgetStatsRollup {
  /** `${widgetId}:${minuteTs}` — re-flushing the same minute overwrites, never
   *  duplicates. */
  id: string
  widgetId: string
  /** Minute bucket start, epoch ms. */
  ts: number
  /** Samples aggregated into this row. */
  n: number
  cpuAvg: number
  cpuMax: number
  fpsAvg: number | null
  frameMaxMs: number | null
  heapAvg: number | null
  heapMax: number | null
  domAvg: number
  domMax: number
  stateBytes: number
  netReqs: number
  netInBytes: number
  netOutBytes: number
  netLatAvg: number | null
  /** Share of the minute's samples taken while the widget was parked off-screen. */
  pausedPct: number
}
