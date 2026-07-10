// Pure layout for Mission Control's execution timeline — a single, now-anchored
// stream of the whole fleet's runs. Kept DOM-free and deterministic (unit-tested in
// test/bots/timeline.test.ts): the component just renders what these return.
//
// One unified stream (not a swimlane per bot) so it scales past a handful of bots and
// reads as "fleet activity". The x-axis is time with NOW pinned at the right edge, so
// as the shared 1s ticker advances, dots drift left — the live auto-scroll falls out
// for free with no imperative scrolling. A tiny per-bot vertical jitter de-occludes
// dots that land at the same instant without breaking the single-stream read.

/** The run fields the timeline needs (kept local so this stays a pure leaf). */
export interface TimelineRun {
  id: string
  bot_id: string
  status: string
  started_at: string
}

export interface TimelineOpts {
  /** Right edge of the axis (epoch ms) — the shared ticker's "now". */
  nowMs: number
  /** How much history the axis spans (ms). */
  windowMs: number
  /** Vertical lanes the jitter spreads dots across. */
  lanes?: number
}

export interface TimelineDot {
  runId: string
  botId: string
  status: string
  /** 0 (window start, left) → 100 (now, right). */
  x: number
  /** 0..lanes-1, a stable per-bot vertical offset. */
  lane: number
}

const DEFAULT_LANES = 5

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** Stable, order-independent hash of a bot id → a lane, so a given bot always jitters
 *  to the same row (djb2). */
export function laneFor(botId: string, lanes: number = DEFAULT_LANES): number {
  let h = 5381
  for (let i = 0; i < botId.length; i++) h = ((h << 5) + h + botId.charCodeAt(i)) | 0
  return Math.abs(h) % Math.max(1, lanes)
}

/** Place each run within the now-anchored window. Runs outside [now-window, now]
 *  (with a small future tolerance for clock skew) are dropped. Order preserved. */
export function timelineLayout(runs: TimelineRun[], opts: TimelineOpts): TimelineDot[] {
  const { nowMs, windowMs } = opts
  const lanes = opts.lanes ?? DEFAULT_LANES
  const start = nowMs - windowMs
  const out: TimelineDot[] = []
  for (const r of runs) {
    const t = Date.parse(r.started_at)
    if (Number.isNaN(t)) continue
    if (t < start || t > nowMs + 2000) continue
    out.push({
      runId: r.id,
      botId: r.bot_id,
      status: r.status,
      x: clamp(((t - start) / windowMs) * 100, 0, 100),
      lane: laneFor(r.bot_id, lanes)
    })
  }
  return out
}

/** Count runs per equal-width time bucket across the window (a density band under the
 *  axis). Bucket 0 is oldest (left), bucket n-1 is newest (right). */
export function bucketRuns(runs: TimelineRun[], opts: { nowMs: number; windowMs: number; buckets: number }): number[] {
  const { nowMs, windowMs, buckets } = opts
  const arr = new Array<number>(Math.max(1, buckets)).fill(0)
  const start = nowMs - windowMs
  const w = windowMs / buckets
  for (const r of runs) {
    const t = Date.parse(r.started_at)
    if (Number.isNaN(t) || t < start || t > nowMs) continue
    const idx = clamp(Math.floor((t - start) / w), 0, buckets - 1)
    arr[idx] = (arr[idx] ?? 0) + 1
  }
  return arr
}
