// Derived numbers every crew board shows: progress, the parallelism ("9m 40s of work in
// 1m 52s"), and the spend. Pure, so the header, the folded summary line and the tests
// agree on one computation.

import { addUsage, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { isLaneSettled, type CrewLane, type CrewMeta, type CrewWidgetRef } from './crewTypes'

export interface CrewTotals {
  count: number
  settled: number
  done: number
  failed: number
  stopped: number
  working: number
  waiting: number
  /** Sum of every lane's own duration — the work done. */
  workMs: number
  /** First lane start to last lane end (or `now` while running) — the wait. */
  wallMs: number
  usage: TokenUsage
  /** Undefined when no lane reported credits (the user's own key). */
  credits?: number
  widgets: CrewWidgetRef[]
  toolCount: number
}

/** A lane's duration so far (or in total once it ended). */
export function laneElapsedMs(lane: Pick<CrewLane, 'startedAt' | 'endedAt'>, now: number): number {
  if (typeof lane.startedAt !== 'number') return 0
  return Math.max(0, (lane.endedAt ?? now) - lane.startedAt)
}

export function crewTotals(meta: CrewMeta | undefined, lanes: CrewLane[], now: number): CrewTotals {
  const t: CrewTotals = {
    count: lanes.length,
    settled: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    working: 0,
    waiting: 0,
    workMs: 0,
    wallMs: 0,
    usage: zeroUsage(),
    widgets: [],
    toolCount: 0
  }
  let first = Number.POSITIVE_INFINITY
  let last = 0
  let anyRunning = false
  const seen = new Set<string>()
  for (const lane of lanes) {
    if (isLaneSettled(lane.status)) t.settled++
    t[lane.status]++
    if (!isLaneSettled(lane.status)) anyRunning = true
    t.workMs += laneElapsedMs(lane, now)
    if (typeof lane.startedAt === 'number') first = Math.min(first, lane.startedAt)
    if (typeof lane.endedAt === 'number') last = Math.max(last, lane.endedAt)
    if (lane.usage) t.usage = addUsage(t.usage, lane.usage)
    if (typeof lane.credits === 'number') t.credits = (t.credits ?? 0) + lane.credits
    t.toolCount += lane.toolCount
    for (const w of lane.widgets ?? []) {
      if (seen.has(w.id)) continue
      seen.add(w.id)
      t.widgets.push(w)
    }
  }
  const start = Number.isFinite(first) ? first : meta?.startedAt
  const end = anyRunning ? now : (meta?.endedAt ?? (last || now))
  t.wallMs = typeof start === 'number' ? Math.max(0, end - start) : 0
  return t
}

/** "1m 52s" / "38s" / "0.4s" — the board's compact duration. */
export function formatCrewDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? `${m}m ${rest}s` : `${m}m`
}

/** Where a lane sits on the crew's shared time axis, as fractions of the wall (0..1). */
export function laneSpan(lane: Pick<CrewLane, 'startedAt' | 'endedAt'>, crewStart: number, wallMs: number, now: number): { left: number, width: number } {
  if (typeof lane.startedAt !== 'number' || wallMs <= 0) return { left: 0, width: 0 }
  const left = Math.min(1, Math.max(0, (lane.startedAt - crewStart) / wallMs))
  const width = Math.min(1 - left, Math.max(0, laneElapsedMs(lane, now) / wallMs))
  return { left, width }
}
