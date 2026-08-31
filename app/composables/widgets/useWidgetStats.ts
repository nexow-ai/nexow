// useWidgetStats — the host-side home of widget runtime metrics (Stats tab).
//
// Samples arrive from whichever Runtime instance is currently running the widget
// (the canvas box at 5s, or the Stats tab's live preview at 1s) via recordProbe;
// they land in a shared useState store keyed by widget id, so the tab's charts
// read reactively no matter which instance produced them — the same reason
// useWidgetLogs holds logs outside the runtime.
//
// Persistence is PER-MINUTE ROLLUPS, not raw samples: a week of 1s samples would
// be 600k rows per widget, a week of minutes is ~10k. Each probe updates the
// current minute's accumulator and stages an idempotent row snapshot
// (`${widgetId}:${minuteTs}`), flushed on an interval — re-flushing a minute as
// it fills simply overwrites its row, so nothing needs to detect "minute done".
// Like logs, a failed flush warns and moves on: telemetry never toasts.
import type { Ref } from 'vue'
import type { WidgetPerfProbe, WidgetStatsSample, WidgetStatsRollup } from '~/widgets/stats/types'
import { appendStatsRollups, getStatsRollups, sweepStatsRetention, clearStatsFor, STATS_RETENTION_MS } from '~/widgets/db/statsDb'

/** Live ring length: 3 minutes of 1s samples (or 15 of background 5s ones). */
const LIVE_RING_CAP = 180
const FLUSH_MS = 15_000
const MINUTE_MS = 60_000

// Transient, client-only bookkeeping (the sampler runs onMounted): the current
// minute's sums per widget, and the staged rows the next flush will write.
interface MinuteAcc {
  minuteTs: number
  n: number
  cpuSum: number
  cpuMax: number
  fpsSum: number
  fpsN: number
  frameMaxMs: number
  heapSum: number
  heapMax: number
  heapN: number
  domSum: number
  domMax: number
  stateBytes: number
  netReqs: number
  netInBytes: number
  netOutBytes: number
  netLatSum: number
  netLatN: number
  pausedN: number
}
const accs = new Map<string, MinuteAcc>()
const staged = new Map<string, WidgetStatsRollup>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

export function useWidgetStats(): {
  liveFor(widgetId: string): WidgetStatsSample[]
  latestFor(widgetId: string): WidgetStatsSample | null
  historyFor(widgetId: string): WidgetStatsRollup[]
  recordProbe(widgetId: string, probe: WidgetPerfProbe): void
  hydrateHistory(widgetId: string): Promise<void>
  clearHistory(widgetId: string): Promise<void>
  flush(): Promise<void>
} {
  const live = useState<Record<string, WidgetStatsSample[]>>('nexow-widget-stats-live', () => ({}))
  const history = useState<Record<string, WidgetStatsRollup[]>>('nexow-widget-stats-history', () => ({}))

  function liveFor(widgetId: string): WidgetStatsSample[] {
    return live.value[widgetId] ?? []
  }

  function latestFor(widgetId: string): WidgetStatsSample | null {
    const ring = live.value[widgetId]
    return ring?.length ? ring[ring.length - 1]! : null
  }

  function historyFor(widgetId: string): WidgetStatsRollup[] {
    return history.value[widgetId] ?? []
  }

  function recordProbe(widgetId: string, probe: WidgetPerfProbe): void {
    if (probe.winMs <= 0) return
    const at = Date.now()
    const sample: WidgetStatsSample = {
      at,
      winMs: probe.winMs,
      cpuPct: Math.min(100, (probe.rafMs / probe.winMs) * 100),
      fps: probe.rafFrames > 0 ? probe.rafFrames / (probe.winMs / 1000) : null,
      frameAvgMs: probe.rafFrames > 0 ? probe.rafMs / probe.rafFrames : null,
      frameMaxMs: probe.rafFrames > 0 ? probe.rafMaxMs : null,
      loopLagMs: probe.loopLagMs,
      heapBytes: probe.heapBytes,
      domNodes: probe.domNodes,
      stateBytes: probe.stateBytes,
      netReqs: probe.netReqs,
      netInBytes: probe.netInBytes,
      netOutBytes: probe.netOutBytes,
      netLatMs: probe.netLatMs,
      resCount: probe.resCount,
      paused: probe.paused
    }
    // Replace-the-array writes so useState consumers always see the change (a
    // pushed-into array nested in a Record is where reactivity goes to die).
    const ring = [...(live.value[widgetId] ?? []), sample]
    if (ring.length > LIVE_RING_CAP) ring.splice(0, ring.length - LIVE_RING_CAP)
    live.value = { ...live.value, [widgetId]: ring }

    // Roll into the current minute.
    const minuteTs = Math.floor(at / MINUTE_MS) * MINUTE_MS
    let acc = accs.get(widgetId)
    if (!acc || acc.minuteTs !== minuteTs) {
      // The finished minute's final snapshot is already staged (every probe
      // stages one), so the accumulator can just start over.
      acc = {
        minuteTs, n: 0, cpuSum: 0, cpuMax: 0, fpsSum: 0, fpsN: 0, frameMaxMs: 0,
        heapSum: 0, heapMax: 0, heapN: 0, domSum: 0, domMax: 0, stateBytes: 0,
        netReqs: 0, netInBytes: 0, netOutBytes: 0, netLatSum: 0, netLatN: 0, pausedN: 0
      }
      accs.set(widgetId, acc)
    }
    acc.n++
    acc.cpuSum += sample.cpuPct
    acc.cpuMax = Math.max(acc.cpuMax, sample.cpuPct)
    if (sample.fps !== null) { acc.fpsSum += sample.fps; acc.fpsN++ }
    if (sample.frameMaxMs !== null) acc.frameMaxMs = Math.max(acc.frameMaxMs, sample.frameMaxMs)
    if (sample.heapBytes !== null) {
      acc.heapSum += sample.heapBytes
      acc.heapMax = Math.max(acc.heapMax, sample.heapBytes)
      acc.heapN++
    }
    acc.domSum += sample.domNodes
    acc.domMax = Math.max(acc.domMax, sample.domNodes)
    acc.stateBytes = sample.stateBytes
    acc.netReqs += sample.netReqs
    acc.netInBytes += sample.netInBytes
    acc.netOutBytes += sample.netOutBytes
    if (sample.netLatMs !== null) { acc.netLatSum += sample.netLatMs * sample.netReqs; acc.netLatN += sample.netReqs }
    if (sample.paused) acc.pausedN++

    const row: WidgetStatsRollup = {
      id: `${widgetId}:${minuteTs}`,
      widgetId,
      ts: minuteTs,
      n: acc.n,
      cpuAvg: acc.cpuSum / acc.n,
      cpuMax: acc.cpuMax,
      fpsAvg: acc.fpsN > 0 ? acc.fpsSum / acc.fpsN : null,
      frameMaxMs: acc.frameMaxMs > 0 ? acc.frameMaxMs : null,
      heapAvg: acc.heapN > 0 ? acc.heapSum / acc.heapN : null,
      heapMax: acc.heapN > 0 ? acc.heapMax : null,
      domAvg: acc.domSum / acc.n,
      domMax: acc.domMax,
      stateBytes: acc.stateBytes,
      netReqs: acc.netReqs,
      netInBytes: acc.netInBytes,
      netOutBytes: acc.netOutBytes,
      netLatAvg: acc.netLatN > 0 ? acc.netLatSum / acc.netLatN : null,
      pausedPct: (acc.pausedN / acc.n) * 100
    }
    staged.set(row.id, row)
    mergeIntoHistory(widgetId, row)
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null
        void flush().catch((err) => console.warn('[nexow] widget stats flush failed', err))
      }, FLUSH_MS)
    }
  }

  // Keep the loaded History section current without a re-hydrate: replace the
  // minute's row in place, or append when it's a new minute.
  function mergeIntoHistory(widgetId: string, row: WidgetStatsRollup): void {
    const rows = history.value[widgetId]
    if (!rows) return
    const i = rows.findIndex((r) => r.id === row.id)
    const next = i >= 0 ? [...rows.slice(0, i), row, ...rows.slice(i + 1)] : [...rows, row]
    history.value = { ...history.value, [widgetId]: next }
  }

  async function flush(): Promise<void> {
    if (staged.size === 0) return
    const rows = [...staged.values()]
    staged.clear()
    await appendStatsRollups(rows)
  }

  async function hydrateHistory(widgetId: string): Promise<void> {
    // Sweep first so the week window is honest even on a device where nothing
    // has flushed for days (the every-Nth-flush sweep never ran).
    await sweepStatsRetention().catch(() => {})
    const rows = await getStatsRollups(widgetId, Date.now() - STATS_RETENTION_MS)
    // Staged minutes not yet flushed win over their persisted versions.
    for (const row of staged.values()) {
      if (row.widgetId !== widgetId) continue
      const i = rows.findIndex((r) => r.id === row.id)
      if (i >= 0) rows[i] = row
      else rows.push(row)
    }
    rows.sort((a, b) => a.ts - b.ts)
    history.value = { ...history.value, [widgetId]: rows }
  }

  async function clearHistory(widgetId: string): Promise<void> {
    for (const [id, row] of staged) if (row.widgetId === widgetId) staged.delete(id)
    accs.delete(widgetId)
    live.value = { ...live.value, [widgetId]: [] }
    history.value = { ...history.value, [widgetId]: [] }
    await clearStatsFor(widgetId)
  }

  return { liveFor, latestFor, historyFor, recordProbe, hydrateHistory, clearHistory, flush }
}
