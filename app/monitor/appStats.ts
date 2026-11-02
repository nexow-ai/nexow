// App-level resource probe for Settings → Performance — the whole-app counterpart of
// the per-widget sampler in widgets/stats (bridge.perfProbe). Same shape of
// contract: accumulate counters continuously, hand back a snapshot-and-reset
// DELTA per read, so a slow or missed tick widens the window instead of losing
// or double-counting work.
//
// What "CPU" means here: the browser gives no process CPU meter, so the number
// is a MAIN-THREAD LOAD estimate — the share of the window the main thread was
// visibly blocked. Chromium reports it directly via Long Tasks (≥50ms chunks);
// elsewhere the estimate falls back to heartbeat-timer overshoot (the same
// congestion signal the widget probe calls loopLagMs). Both undercount short
// busy slices — honest hints in the panel say "estimate", not "meter".
//
// No DOM framework, no Vue: unit-testable, owned by useAppStats.

export interface AppStatsSample {
  at: number
  /** Wall-clock window this sample's deltas cover, ms. */
  winMs: number
  /** Main-thread load estimate, 0–100 (see header). */
  cpuPct: number
  /** Long-task ms observed in the window; null when the browser can't report them. */
  longTaskMs: number | null
  fps: number | null
  /** Longest gap between two painted frames in the window, ms. */
  frameMaxMs: number | null
  /** Average heartbeat overshoot per tick — event-loop congestion, ms. */
  loopLagMs: number
  /** usedJSHeapSize — Chromium-only, renderer-wide (the whole app), else null. */
  heapBytes: number | null
  heapLimitBytes: number | null
  domNodes: number
  /** Resource-timing deltas: every fetch/XHR/script/img/media the page loaded. */
  netReqs: number
  /** Bytes received. 0 for cross-origin responses without Timing-Allow-Origin,
   *  so this is a floor, not a total — the request count is always complete. */
  netInBytes: number
  /** Subset of netReqs whose initiator was fetch / XHR / beacon. */
  netFetchReqs: number
  /** Subset whose initiator was a script. */
  netScriptReqs: number
  /** Subset whose initiator was img / css / link / media. */
  netAssetReqs: number
  /** Resources served from cache (transferSize 0 with a non-zero body). */
  netCacheHits: number
  /** Sampled while the tab was hidden (rAF parked, timers throttled). */
  hidden: boolean
}

export interface AppStatsProbe {
  read(): AppStatsSample
  dispose(): void
}

const HEARTBEAT_MS = 500

function supportsEntryType(type: string): boolean {
  try {
    return PerformanceObserver.supportedEntryTypes?.includes(type) ?? false
  }
  catch {
    return false
  }
}

/** Wire the observers and loops; the caller owns the tick and MUST dispose. */
export function createAppStatsProbe(): AppStatsProbe {
  const longTaskSupported = supportsEntryType('longtask')

  let longTaskMs = 0
  let frames = 0
  let frameMaxMs = 0
  let lagSum = 0
  let lagN = 0
  let netReqs = 0
  let netInBytes = 0
  let netFetchReqs = 0
  let netScriptReqs = 0
  let netAssetReqs = 0
  let netCacheHits = 0

  const observers: PerformanceObserver[] = []

  if (longTaskSupported) {
    try {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTaskMs += entry.duration
      })
      obs.observe({ type: 'longtask' })
      observers.push(obs)
    }
    catch { /* observer refused: fall back to heartbeat lag below */ }
  }

  if (supportsEntryType('resource')) {
    try {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const r = entry as PerformanceResourceTiming
          netReqs++
          netInBytes += r.transferSize || r.encodedBodySize || 0
          const kind = r.initiatorType || ''
          if (kind === 'fetch' || kind === 'xmlhttprequest' || kind === 'beacon') netFetchReqs++
          else if (kind === 'script') netScriptReqs++
          else if (kind === 'img' || kind === 'image' || kind === 'css' || kind === 'link' || kind === 'video' || kind === 'audio' || kind === 'icon') netAssetReqs++
          // Disk/memory cache: a body arrived but nothing crossed the network.
          if (r.transferSize === 0 && (r.encodedBodySize > 0 || r.decodedBodySize > 0)) netCacheHits++
        }
      })
      obs.observe({ type: 'resource' })
      observers.push(obs)
    }
    catch { /* no resource timing: the network card just reads 0 */ }
  }

  // Frame counter. rAF parks while the tab is hidden — read() reports fps null
  // for a frameless window rather than pretending the app froze.
  let rafHandle = 0
  let lastFrameTs = 0
  const onFrame = (ts: number) => {
    if (lastFrameTs > 0) frameMaxMs = Math.max(frameMaxMs, ts - lastFrameTs)
    lastFrameTs = ts
    frames++
    rafHandle = requestAnimationFrame(onFrame)
  }
  rafHandle = requestAnimationFrame(onFrame)

  // Heartbeat overshoot — congestion on the shared main thread. Per-tick lag is
  // clamped to one period: background throttling stretches the interval itself,
  // and an unclamped first tick after a resume would read as a giant stall.
  let lastBeat = performance.now()
  const heartbeat = setInterval(() => {
    const now = performance.now()
    const lag = Math.min(HEARTBEAT_MS, Math.max(0, now - lastBeat - HEARTBEAT_MS))
    lastBeat = now
    lagSum += lag
    lagN++
  }, HEARTBEAT_MS)

  let lastRead = performance.now()

  function read(): AppStatsSample {
    const now = performance.now()
    const winMs = Math.max(1, now - lastRead)
    lastRead = now

    const loopLagMs = lagN > 0 ? lagSum / lagN : 0
    const cpuPct = longTaskSupported
      ? Math.min(100, (longTaskMs / winMs) * 100)
      : Math.min(100, (loopLagMs / HEARTBEAT_MS) * 100)

    const memory = (performance as Performance & {
      memory?: { usedJSHeapSize: number, jsHeapSizeLimit: number }
    }).memory

    const sample: AppStatsSample = {
      at: Date.now(),
      winMs,
      cpuPct,
      longTaskMs: longTaskSupported ? longTaskMs : null,
      fps: frames > 0 ? frames / (winMs / 1000) : null,
      frameMaxMs: frames > 0 ? frameMaxMs : null,
      loopLagMs,
      heapBytes: memory?.usedJSHeapSize ?? null,
      heapLimitBytes: memory?.jsHeapSizeLimit ?? null,
      domNodes: document.getElementsByTagName('*').length,
      netReqs,
      netInBytes,
      netFetchReqs,
      netScriptReqs,
      netAssetReqs,
      netCacheHits,
      hidden: document.hidden
    }

    longTaskMs = 0
    frames = 0
    frameMaxMs = 0
    lastFrameTs = 0
    lagSum = 0
    lagN = 0
    netReqs = 0
    netInBytes = 0
    netFetchReqs = 0
    netScriptReqs = 0
    netAssetReqs = 0
    netCacheHits = 0

    return sample
  }

  function dispose() {
    cancelAnimationFrame(rafHandle)
    clearInterval(heartbeat)
    for (const obs of observers) obs.disconnect()
  }

  return { read, dispose }
}

// ---- static-ish environment readouts (System section) -----------------------

export interface ConnectionInfo {
  effectiveType: string | null
  downlinkMbps: number | null
  rttMs: number | null
}

/** Network Information API — Chromium-only; null elsewhere. */
export function readConnectionInfo(): ConnectionInfo | null {
  const conn = (navigator as Navigator & {
    connection?: { effectiveType?: string, downlink?: number, rtt?: number }
  }).connection
  if (!conn) return null
  return {
    effectiveType: conn.effectiveType ?? null,
    downlinkMbps: typeof conn.downlink === 'number' ? conn.downlink : null,
    rttMs: typeof conn.rtt === 'number' ? conn.rtt : null
  }
}

export interface DeviceInfo {
  cores: number | null
  /** Coarse bucket (≤8) by design — the API caps what it discloses. */
  deviceMemoryGb: number | null
}

export function readDeviceInfo(): DeviceInfo {
  const nav = navigator as Navigator & { deviceMemory?: number }
  return {
    cores: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : null,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null
  }
}
