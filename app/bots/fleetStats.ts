// Pure fleet-stats derivation for the Bots "Mission Control" cockpit. The stat bar
// mixes two data sources: cheap facts read straight off the already-loaded bot rows
// (how many are active, when the next heartbeat is due) and exact 24h counters that
// the composable fetches as HEAD count queries (a bounded row slice would undercount
// runs at fleet scale — 50 bots @15m ≈ 4,800 runs/day). This module is the pure,
// DOM-free glue that folds both into the numbers the UI renders, so it stays
// unit-testable (test/bots/fleetStats.test.ts) with no I/O.

import { countNeedsAttention } from './health'

/** The subset of a bot row the stat bar needs (kept local so this module doesn't
 *  depend on the Supabase-typed composable and stays a pure leaf). The health
 *  fields are optional so a caller projecting an older row still type-checks. */
export interface FleetBot {
  enabled: boolean
  /** ISO timestamp of the bot's next due run (server-authoritative). */
  next_run_at: string | null
  last_status: string | null
  last_run_at?: string | null
  lease_until?: string | null
  consecutive_failures?: number | null
  pause_reason?: string | null
}

/** The exact 24h counters the composable fetches via HEAD count queries. */
export interface FleetCounts {
  runs24h: number
  errorRuns24h: number
  signals24h: number
}

export interface FleetStats {
  activeBots: number
  /** Bots the user should look at — auto-paused, retrying, or overdue. The one
   *  number in the strip that is a call to action rather than a statistic. */
  needsAttention: number
  runs24h: number
  signals24h: number
  /** Share of the last 24h runs that errored, as a 0–100 percentage. */
  errorRatePct: number
  /** Epoch ms of the soonest enabled bot's next run, or null if none are enabled. */
  nextHeartbeatAt: number | null
  /** Milliseconds until nextHeartbeatAt (clamped at 0), or null if none. */
  nextHeartbeatMs: number | null
}

/** Epoch ms of the earliest `next_run_at` among ENABLED bots, or null if none are
 *  enabled (a paused bot has no scheduled heartbeat). Ignores unparseable dates. */
export function nextHeartbeatAt(bots: FleetBot[]): number | null {
  let soonest: number | null = null
  for (const b of bots) {
    if (!b.enabled || !b.next_run_at) continue
    const t = Date.parse(b.next_run_at)
    if (Number.isNaN(t)) continue
    if (soonest === null || t < soonest) soonest = t
  }
  return soonest
}

/** Fold the loaded bots + fetched 24h counters into the stat-bar numbers. `nowMs`
 *  is passed in (from the shared 1s ticker) so the countdown stays deterministic. */
export function deriveFleetStats(bots: FleetBot[], counts: FleetCounts, nowMs: number): FleetStats {
  const activeBots = bots.reduce((n, b) => n + (b.enabled ? 1 : 0), 0)
  const errorRatePct = counts.runs24h > 0 ? (counts.errorRuns24h / counts.runs24h) * 100 : 0
  const heartbeatAt = nextHeartbeatAt(bots)
  return {
    activeBots,
    needsAttention: countNeedsAttention(bots, nowMs),
    runs24h: counts.runs24h,
    signals24h: counts.signals24h,
    errorRatePct,
    nextHeartbeatAt: heartbeatAt,
    nextHeartbeatMs: heartbeatAt === null ? null : Math.max(0, heartbeatAt - nowMs)
  }
}
