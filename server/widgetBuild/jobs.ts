// The widget_build_jobs row: create, settle, park, claim, lease, cancel and progress writes.
// See server/utils/widgetBuildJobs.ts.

import type { Json } from '~/types/database.types'
import type { WidgetBuildProgress } from '../utils/widgetBuildProgress'
import { pgSafe } from '../../app/sync/pgSafe'
import type { Db, WidgetBuildPayload } from './types'
import { isBuildCheckpoint } from './checkpoint'

/**
 * The job lease. Short, and RENEWED by a heartbeat (startLeaseHeartbeat) for as long as a
 * worker is demonstrably alive — the route and every runner beat it. A live run is never
 * double-claimed, and a worker that dies (evicted, a deploy, a CPU limit) has its turn
 * rescued from the last checkpoint within a few minutes rather than after a whole slice.
 */
export const BUILD_LEASE_MS = 3 * 60_000
/** How often a live run renews its lease. */
export const BUILD_HEARTBEAT_MS = 45_000

/** Insert the job row for a starting chat build turn ('running', route-held lease). */
export async function createBuildJob(
  db: Db,
  input: {
    userId: string
    widgetId: string
    payload: WidgetBuildPayload
    turnId?: string | null
    /** Set when the turn was sent on someone else's live shared screen: the job
     *  belongs to the sender (their widget, their thread) but is billed to the
     *  session owner. Without it a rescued build would bill the guest — who may
     *  have no credits at all — and die at the gate instead of finishing. */
    payerId?: string | null
    collabSessionId?: string | null
  }
): Promise<string | null> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .insert({
      user_id: input.userId,
      widget_id: input.widgetId,
      status: 'running',
      payload: pgSafe(input.payload) as unknown as Json,
      // The turn's idempotency key: lets the client cancel BY TURN (it does not know the
      // job id) and lets the persist path recognize a turn it already recorded.
      turn_id: input.turnId ?? null,
      payer_id: input.payerId ?? null,
      collab_session_id: input.collabSessionId ?? null,
      // Never null on a row this code runs: the lease heartbeat and the phase writes filter
      // on `phase` to stay off PARKED rows, and SQL's NULL <> 'x' would exclude a null one.
      phase: 'starting',
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .select('id')
    .single()
  if (error) {
    // The turn's slot is taken by a BYOK PRESENCE MARKER for the same turn (a client that
    // decided "private" before its AI mode had settled — see useWidgetAI.chat). This request
    // is the real, platform build: adopt the row instead of running without durability.
    if (error.code === '23505' && input.turnId) {
      const { data: adopted, error: adoptError } = await db
        .from('widget_build_jobs')
        .update({
          byok: false,
          status: 'running',
          phase: 'starting',
          payload: pgSafe(input.payload) as unknown as Json,
          payer_id: input.payerId ?? null,
          collab_session_id: input.collabSessionId ?? null,
          lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
        })
        .eq('user_id', input.userId)
        .eq('turn_id', input.turnId)
        .eq('byok', true)
        .is('cancelled_at', null)
        .select('id')
      if (!adoptError && adopted?.length) return adopted[0]!.id
    }
    // Job bookkeeping is durability, not correctness: a jobs-table outage must not
    // block a generation the user is watching. Log loudly and degrade.
    console.error('[widget-build] job insert failed', error)
    return null
  }
  return data?.id ?? null
}

export async function markJobDone(db: Db, jobId: string, versionId?: string | null): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'done', phase: 'done', error: null, lease_until: null, version_id: versionId ?? null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark done failed', jobId, error)
}

export async function markJobError(db: Db, jobId: string, message: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'error', phase: 'error', error: pgSafe(message.slice(0, 500)), lease_until: null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark error failed', jobId, error)
}

/**
 * Client went away mid-run: hand the job to the sweep for a detached re-run.
 *
 * A stream cancel cannot distinguish an intentional Stop from a dead connection, so this
 * must NOT requeue a turn the user cancelled — doing so re-ran the build, re-charged the
 * credit gate, and resurrected a turn the client had already retracted from the thread.
 * The client marks the turn 'cancelled' (cancel_widget_build) before aborting; the status
 * filter below is what makes that stick, because 'cancelled' is terminal.
 */
export async function requeueJob(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'queued', lease_until: null })
    .eq('id', jobId)
    // Never requeue a job that already settled (done/error/cancelled raced the disconnect).
    .eq('status', 'running')
    .is('cancelled_at', null)
  if (error) console.error('[widget-build] requeue failed', jobId, error)
}

/**
 * PARKED rows. A turn waiting for its next slice (or for a retry after a failed one) is NOT
 * put back to 'queued': it stays 'running' on a far-future lease, with its phase saying why.
 *
 * The reason is every deployment that shares this database. Only production runs the
 * widgets:build cron, and until it runs THIS code it claims what the old code claims —
 * 'queued' rows and 'running' rows whose lease expired — and re-runs them from scratch under
 * the old 300 s limit, which is exactly the "did not finish inside the time limit" failure
 * this design exists to end. A parked row matches neither, so old code leaves it alone; the
 * new sweep, the continue route and the tab's driver claim it BY PHASE (see claimBuildJob).
 */
export const PARKED_PHASES = ['continuing', 'retrying'] as const
export type ParkedPhase = (typeof PARKED_PHASES)[number]
/** How long a parked row's lease reads as live to old code: far past any real wait. */
export const PARKED_LEASE_MS = 30 * 24 * 60 * 60_000

export function isParkedPhase(phase: string | null | undefined): phase is ParkedPhase {
  return phase === 'continuing' || phase === 'retrying'
}

/** Park a live slice's row for its next claimant. Resolves true when parked (the row was
 *  still running and not cancelled — a Stop always wins). */
async function parkJob(db: Db, jobId: string, phase: ParkedPhase, extra: { attempts?: number } = {}): Promise<boolean> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .update({ status: 'running', phase, lease_until: new Date(Date.now() + PARKED_LEASE_MS).toISOString(), ...extra })
    .eq('id', jobId)
    // As requeueJob: never revive a turn that settled or was cancelled meanwhile.
    .eq('status', 'running')
    .is('cancelled_at', null)
    .select('id')
  if (error) console.error('[widget-build] park failed', jobId, phase, error)
  return !error && !!data?.length
}

/**
 * Hand a turn to its NEXT SLICE: parked with phase 'continuing' and the checkpoint already
 * on the payload. Not an attempt — `attempts` meters FAILURES (MAX_ATTEMPTS), and a long
 * build that hands over ten times has not failed ten times.
 */
export function requeueContinuation(db: Db, jobId: string, opts: { progressed?: boolean } = {}): Promise<boolean> {
  // A slice that COMPLETED a round moved the build forward, so the failures before it are
  // behind it: `attempts` counts failures in a row. Without the reset, a long build that hit
  // three unrelated transient errors an hour apart was failed while it was still progressing.
  return parkJob(db, jobId, 'continuing', opts.progressed ? { attempts: 0 } : {})
}

/** A slice FAILED (an upstream error): parked for a retry, which does count as an attempt;
 *  the checkpoint stays, so the retry resumes from the last completed round. */
export function parkForRetry(db: Db, jobId: string): Promise<boolean> {
  return parkJob(db, jobId, 'retrying')
}

/** Is this row due for a claim right now — waiting (queued or parked), or abandoned by a
 *  worker whose lease ran out? */
export function isDueBuildJob(row: { status: string; phase?: string | null; lease_until?: string | null }, nowIso: string): boolean {
  if (row.status === 'queued') return true
  if (row.status !== 'running') return false
  return isParkedPhase(row.phase) || (!!row.lease_until && row.lease_until < nowIso)
}

/**
 * Claim a due row for one slice — the sweep, the continue route and nothing else take a job
 * this way. Optimistic: the UPDATE re-asserts the exact branch that made the row due (its
 * status, its parked phase, or its expired lease), so of two claimants only one matches.
 * A continuation costs no attempt; anything else does. Resolves the claimed attempt count,
 * or null when someone else got there first.
 */
export async function claimBuildJob(
  db: Db,
  row: { id: string; status: string; phase?: string | null; attempts: number; payload?: unknown; lease_until?: string | null },
  nowIso: string
): Promise<{ attempts: number } | null> {
  const parked = row.status === 'running' && isParkedPhase(row.phase)
  const q = db
    .from('widget_build_jobs')
    .update({
      status: 'running',
      phase: 'resumed',
      attempts: row.attempts + (isContinuation(row) ? 0 : 1),
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .eq('id', row.id)
    .is('cancelled_at', null)
  // NO `.or()` on an UPDATE (PostgREST rejects logic trees there) — plain filters per branch.
  const branch = row.status === 'queued'
    ? q.eq('status', 'queued')
    : parked
      ? q.eq('status', 'running').eq('phase', row.phase as string)
      : q.eq('status', 'running').lt('lease_until', nowIso)
  const { data, error } = await branch.select('id, attempts')
  if (error || !data?.length) return null
  return { attempts: data[0]!.attempts }
}

/** Is this row a turn that handed over to a next slice (claim it without an attempt)?
 *  The phase is what tells a hand-over from a failure requeued with its checkpoint still
 *  on the payload — that one IS an attempt, or a slice that always throws would retry
 *  forever. */
export function isContinuation(row: { payload?: unknown; phase?: string | null }): boolean {
  if (row.phase !== 'continuing') return false
  const resume = (row.payload as { resume?: unknown } | null | undefined)?.resume
  return isBuildCheckpoint(resume)
}

/** Renew the job lease while a run is alive. Returns the stop function. */
export function startLeaseHeartbeat(db: Db, jobId: string): () => void {
  const timer = setInterval(() => {
    void db
      .from('widget_build_jobs')
      .update({ lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString() })
      .eq('id', jobId)
      .eq('status', 'running')
      // A beat landing after the row was PARKED must not shorten its lease back to minutes —
      // that would hand it to old sweep code once it lapsed.
      .neq('phase', 'continuing')
      .neq('phase', 'retrying')
      .then(({ error }) => {
        if (error) console.warn('[widget-build] lease renewal failed', jobId, error.message)
      })
  }, BUILD_HEARTBEAT_MS)
  return () => clearInterval(timer)
}

/** Mark a turn cancelled from server code (the route's own cancel path can also reach
 *  this when it already knows the client asked to stop). Terminal — the sweep skips it. */
export async function markJobCancelled(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null })
    .eq('id', jobId)
    .in('status', ['queued', 'running'])
  if (error) console.error('[widget-build] mark cancelled failed', jobId, error)
}

/** Has this job been cancelled while we were streaming? Read right before a requeue, so a
 *  Stop that arrives during the run still wins the race against the disconnect handler. */
export async function jobWasCancelled(db: Db, jobId: string): Promise<boolean> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .select('status, cancelled_at')
    .eq('id', jobId)
    .maybeSingle()
  if (error) return false
  return data?.status === 'cancelled' || !!data?.cancelled_at
}

/** Best-effort live transcript checkpoint for cross-device / detached progress. Never throws. */
export async function pushProgress(db: Db, jobId: string, progress: WidgetBuildProgress): Promise<void> {
  try {
    const { error } = await db
      .from('widget_build_jobs')
      .update({ progress: pgSafe(progress) as unknown as Json })
      .eq('id', jobId)
    if (error) console.warn('[widget-build] progress update failed', jobId, error.message)
  } catch (err) {
    console.warn('[widget-build] progress update failed', jobId, err)
  }
}

/** Best-effort live phase for cross-device progress (fire-and-forget). */
export function pushPhase(db: Db, jobId: string, phase: string): void {
  void db
    .from('widget_build_jobs')
    .update({ phase })
    .eq('id', jobId)
    // A late write must never un-park a row (its phase is what makes it claimable).
    .neq('phase', 'continuing')
    .neq('phase', 'retrying')
    .then(({ error }) => {
      if (error) console.warn('[widget-build] phase update failed', jobId, error.message)
    })
}
