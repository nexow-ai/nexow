// Per-lane Stop for crews that run inside a durable server run (see migration 0190).
//
// The owner's Stop reaches whichever isolate holds the run through a row in
// crew_lane_stops; the runner polls its own run's rows and aborts the matching lanes.
// Deploys ship before migrations, so a missing table (PGRST205) must not break a run:
// the poller simply stops polling and Stop answers 503 until the table exists.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type Db = SupabaseClient<Database>

export type CrewRunKind = 'copilot' | 'build'

/** How often a running crew looks for Stops — one query per run, not per lane. */
export const LANE_STOP_POLL_MS = 2_000

function tableMissing(error: { code?: string, message?: string } | null): boolean {
  return !!error && (error.code === 'PGRST205' || error.code === '42P01' || /crew_lane_stops/.test(error.message ?? '') && /does not exist|schema cache/i.test(error.message ?? ''))
}

/** Record the owner's Stop for one lane. Idempotent. Throws 503 when the table is absent. */
export async function requestLaneStop(
  db: Db,
  stop: { userId: string, runKind: CrewRunKind, runId: string, laneId: string }
): Promise<void> {
  const { error } = await db
    .from('crew_lane_stops')
    .upsert(
      { user_id: stop.userId, run_kind: stop.runKind, run_id: stop.runId, lane_id: stop.laneId },
      { onConflict: 'run_kind,run_id,lane_id', ignoreDuplicates: true }
    )
  if (error) {
    throw createError({ statusCode: 503, statusMessage: tableMissing(error) ? 'Stopping one agent is not available yet' : 'Could not stop the agent' })
  }
}

/**
 * Poll one run's Stops and report each newly stopped lane once. Returns a dispose
 * function. Never throws; a missing table ends the polling quietly.
 */
export function pollLaneStops(
  db: Db,
  run: { runKind: CrewRunKind, runId: string },
  onStop: (laneId: string) => void,
  intervalMs = LANE_STOP_POLL_MS
): () => void {
  const seen = new Set<string>()
  let stopped = false
  let inFlight = false
  const tick = async () => {
    if (stopped || inFlight) return
    inFlight = true
    try {
      const { data, error } = await db
        .from('crew_lane_stops')
        .select('lane_id')
        .eq('run_kind', run.runKind)
        .eq('run_id', run.runId)
      if (error) {
        if (tableMissing(error)) dispose()
        return
      }
      for (const row of data ?? []) {
        if (seen.has(row.lane_id)) continue
        seen.add(row.lane_id)
        onStop(row.lane_id)
      }
    } catch {
      /* the next tick tries again */
    } finally {
      inFlight = false
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  function dispose() {
    stopped = true
    clearInterval(timer)
  }
  return dispose
}

/** Housekeeping: drop Stops older than a day (runs last minutes). Best-effort. */
export async function sweepOldLaneStops(db: Db): Promise<void> {
  const { error } = await db
    .from('crew_lane_stops')
    .delete()
    .lt('created_at', new Date(Date.now() - 24 * 60 * 60_000).toISOString())
  if (error && !tableMissing(error)) console.warn('[crew] lane-stop sweep failed', error.message)
}
