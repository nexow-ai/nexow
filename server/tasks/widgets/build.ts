// The detached widget-build sweep. Fired every minute by the same Cloudflare Cron
// Trigger as bots:tick (declared in wrangler.jsonc; Nitro's scheduledTasks maps the
// expression to both tasks). Claims build jobs whose client went away — 'queued'
// (requeued by the generate route on disconnect) or 'running' past their lease (the
// worker died mid-run) — and re-runs each turn end-to-end via executeBuildJob, which
// persists the result into the user's replicated user_docs record. Every signed-in
// device then just sees the built widget appear.
//
// Claims are optimistic per-job UPDATEs conditioned on the job still being due, so
// overlapping sweeps (a slow run straddling the next minute's fire) never double-run
// one job. Attempts are capped: a job that keeps dying goes to 'error', which the
// client surfaces as a retryable "interrupted" chat card.
//
// Two phases, deliberately different shapes. CLAIMS run sequentially, oldest first —
// they are cheap DB round-trips, and claiming everything up front (before any model
// call) is what closed the old claim-then-abandon window that burned attempts on
// builds the model was never called for. RUNS are grouped by widget: jobs for the
// SAME widget stay sequential in age order (two rescued turns of one widget both
// append a version and rewrite the same widget head + chat docs — concurrently they
// interleave two tool loops on one record), while different widgets run
// CONCURRENTLY, so one slow build no longer starves the batch and a full batch's
// wall clock is the slowest job, not the sum. The same serialization is enforced
// ACROSS invocations by the busy-widget scan below: a widget whose previous turn is
// still running on a live lease anywhere (an overlapping sweep, the route's
// attached run, a BYOK browser build) has its due jobs deferred, not claimed.

import { serviceRoleClient } from '../../utils/supabaseService'
import { flushWidgetActivity } from '../../utils/widgetActivity'
import { claimBuildJob, executeBuildJob, failBuildJob, isParkedPhase, isTerminalUpstream, markJobDone, parkForRetry, turnAlreadySettled } from '../../utils/widgetBuildJobs'

// Builds are heavy (a slice runs up to WIDGET_BUILD_TIMEOUT_MS). BATCH is also the
// run-phase concurrency cap: 3 simultaneous Anthropic streams sits comfortably under
// a Worker invocation's simultaneous-connection allowance with room for each build's
// probe/doc/DB subrequests; leftovers stay due and the next minute's sweep picks
// them up (its claims are what keep an overlapping run honest).
const BATCH = 3
const MAX_ATTEMPTS = 3
/**
 * Wall-clock budget for the CLAIM phase.
 *
 * `attempts` is incremented at CLAIM time, so a claim this invocation never gets to
 * run — historically possible because builds ran sequentially AFTER earlier claims,
 * for up to WIDGET_BUILD_TIMEOUT_MS each — advanced the counter with ZERO work done, and
 * three such abandonments terminally marked a build "kept failing" without the model
 * ever having been called. Claims now all land BEFORE any build starts and every
 * claimed job is launched immediately, so the only thing left for this budget to
 * guard is a pathologically slow claim loop itself (a hung DB): stop claiming, leave
 * the rest due, and let the next minute retry. That is what keeps the attempt
 * counter meaning "we tried" rather than "we looked at it".
 */
const SWEEP_BUDGET_MS = 150_000
// Finished jobs are kept briefly for status queries, then swept out.
const SETTLED_RETENTION_MS = 24 * 60 * 60 * 1000
/**
 * A FAILED job is kept far longer: its row holds the checkpoint — the conversation so far,
 * every file the build wrote — that the chat's Retry continues from (see resumeBuildJob).
 * Swept after a day, a failed build's work was gone for good the next morning.
 */
const FAILED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'widgets:build',
    description: 'Re-run detached widget build jobs (client disconnected mid-build)'
  },
  async run() {
    const nowIso = new Date().toISOString()
    const summary: {
      due: number
      ok: number
      failed: number
      requeued: number
      /** BYOK markers whose browser went away (never re-run, only cleared). */
      reaped?: number
      /** Due jobs left for the next sweep because this one ran out of wall clock. */
      deferred?: number
      /** Long builds this sweep advanced by one slice and handed to the next. */
      continued?: number
      /** Due jobs whose turn was already answered in the thread: marked done, not re-run. */
      settled?: number
      error?: string
    } = {
      due: 0,
      ok: 0,
      failed: 0,
      requeued: 0
    }

    let supabase
    try {
      supabase = serviceRoleClient()
    }
    catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }

    // The ISO timestamp is double-quoted: colons are reserved characters in
    // PostgREST's or= filter grammar and break the parse unquoted.
    // Due = queued, PARKED for its next slice or a retry (see PARKED_PHASES — 'running' on a
    // far-future lease so pre-slicing sweep code never takes it), or running on a lapsed lease.
    const dueFilter = `status.eq.queued,and(status.eq.running,phase.eq.continuing),and(status.eq.running,phase.eq.retrying),and(status.eq.running,lease_until.lt."${nowIso}")`
    const { data, error } = await supabase
      .from('widget_build_jobs')
      .select('*')
      .or(dueFilter)
      // A turn the user cancelled on purpose is NEVER re-run. 'cancelled' is terminal so it
      // cannot match dueFilter, but the explicit null check also covers a job cancelled
      // between being queued and being claimed.
      .is('cancelled_at', null)
      // A BYOK turn runs in the user's browser against their own key, which never leaves it.
      // The row exists only so other devices can SEE the build; claiming it would burn
      // attempts on a turn this server has no credentials to run and then mark the user's
      // healthy build failed. Expired BYOK markers are reaped separately (see below).
      .eq('byok', false)
      .order('created_at', { ascending: true })
      .limit(BATCH)

    if (error) {
      summary.error = error.message
      return { result: summary }
    }
    const rows = data ?? []
    summary.due = rows.length

    // Same-widget serialization must hold ACROSS invocations too, not just within
    // this batch's groups: a widget can already have a run in flight on a LIVE lease
    // — a previous sweep's still-going build (sweeps overlap by design: a ~2-minute
    // build straddles the next minute's fire), the generate route's own attached
    // run, or a BYOK build in the user's browser. Claiming a second turn of that
    // widget now would launch the exact two-loops-on-one-record interleaving the
    // group serialization below exists to prevent. Snapshot the busy widgets and
    // defer their due jobs to a later sweep (their claims stay unburned). Note this
    // scan deliberately does NOT filter byok — the browser's build is just as live.
    // Best-effort: on a scan error, proceed unguarded (the pre-parallelism odds)
    // rather than stalling every rescue on a transient read failure.
    let busyWidgets = new Set<string>()
    if (rows.length) {
      const { data: running, error: runningError } = await supabase
        .from('widget_build_jobs')
        .select('widget_id, phase')
        .eq('status', 'running')
        .gte('lease_until', nowIso)
        .is('cancelled_at', null)
      if (runningError) console.warn('[widgets:build] busy-widget scan failed', runningError.message)
      // A PARKED row is waiting, not running: its far-future lease must not mark its own
      // widget busy, or the turn would defer itself forever.
      else busyWidgets = new Set((running ?? []).filter((r) => !isParkedPhase(r.phase)).map((r) => r.widget_id))
    }

    // ── Claim phase: sequential, oldest first ─────────────────────────────────
    const startedAt = Date.now()
    const claimedJobs: typeof rows = []
    for (const row of rows) {
      // Don't claim work this invocation cannot launch. A claim we abandon still costs the
      // job an attempt (see SWEEP_BUDGET_MS), and three abandoned claims terminally fail a
      // build the model was never called for. Leftovers stay due and the next minute picks
      // them up.
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }
      // Another run of this widget is live somewhere (see the busy scan above) —
      // leave this turn due; it replays once that run's job settles or its lease dies.
      if (busyWidgets.has(row.widget_id)) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }
      // The turn is already answered in the thread: the build finished and the client
      // persisted it, but the job never got its 'done'. Settle it without running it again.
      const settled = await turnAlreadySettled(supabase, row)
      if (settled) {
        await markJobDone(supabase, row.id, settled.versionId)
        summary.settled = (summary.settled ?? 0) + 1
        continue
      }
      // Optimistic claim: take the lease only if the job is still due — the branch that made
      // it due (queued / parked phase / lapsed lease) is re-asserted in the UPDATE, so a
      // raced claim (another sweep, the owner's tab) comes back empty and is skipped. A
      // continuation costs no attempt; a fresh run or a retry does. See claimBuildJob.
      const claimed = await claimBuildJob(supabase, row, nowIso)
      if (!claimed) continue

      const attempts = claimed.attempts
      if (attempts > MAX_ATTEMPTS) {
        // Given up — but the work is not: the failed turn goes into the chat from its
        // checkpoint, and the row keeps that checkpoint for the chat's Retry to continue.
        await failBuildJob(supabase, row, 'build kept failing — retry from the widget chat')
        summary.failed++
        continue
      }
      claimedJobs.push({ ...row, attempts })
    }

    // ── Run phase: same-widget jobs sequential, different widgets concurrent ──
    // The due SELECT sorted oldest-first and the claim loop preserved that, so each
    // group replays its widget's turns in the order they were sent.
    const groups = new Map<string, typeof rows>()
    for (const job of claimedJobs) {
      const group = groups.get(job.widget_id)
      if (group) group.push(job)
      else groups.set(job.widget_id, [job])
    }
    // allSettled, not all: a group's own error paths are handled per job below, but
    // the housekeeping after this must run even if one group somehow rejects — a
    // skipped BYOK reap strands "building…" markers on every device.
    await Promise.allSettled(
      [...groups.values()].map(async (jobs) => {
        for (const job of jobs) {
          try {
            // One SLICE. A long build hands over to the next slice from its checkpoint
            // (the next sweep, or the user's tab driving it) — running long is never a
            // failure. A cut-off mid-round resumes too; executeBuildJob decides that itself.
            const outcome = await executeBuildJob(supabase, job)
            if (outcome?.status === 'continued') summary.continued = (summary.continued ?? 0) + 1
            else if (outcome?.status === 'stopped') summary.failed++
            else summary.ok++
          } catch (err) {
            // Terminal on the last allowed attempt; otherwise back to the queue for the
            // next sweep (transient upstream failures usually clear within a minute). The
            // checkpoint stays on the payload, so the retry resumes from the last round.
            // An AI account that cannot pay for the request fails at once: no retry clears it.
            if (job.attempts >= MAX_ATTEMPTS || isTerminalUpstream(err)) {
              // The failing slice already saved everything it had (see runBuildJob); this
              // records the failed turn in the chat from it.
              await failBuildJob(supabase, job, err instanceof Error ? err.message : String(err))
              summary.failed++
            } else {
              // PARKED for the retry (not 'queued'): see PARKED_PHASES.
              await parkForRetry(supabase, job.id)
              summary.requeued++
            }
          }
        }
      })
    )

    // Reap BYOK markers whose browser went away. These are never CLAIMED (no key to run
    // them with) but they must not linger 'running' forever: every device would keep showing
    // "building…" and send()'s turn lock would keep the user out of their own widget. Marking
    // them errored is the honest outcome — the build really is gone — and the thread falls
    // back to its retryable "interrupted" card.
    const { data: reaped, error: reapError } = await supabase.rpc('reap_expired_byok_builds')
    if (reapError) console.warn('[widgets:build] byok reap failed', reapError.message)
    else if (typeof reaped === 'number' && reaped > 0) summary.reaped = reaped

    // Sweep out settled jobs past retention (best-effort): finished ones after a day, failed
    // ones — whose checkpoint Retry continues from — after a month.
    await supabase
      .from('widget_build_jobs')
      .delete()
      .eq('status', 'done')
      .lt('updated_at', new Date(Date.now() - SETTLED_RETENTION_MS).toISOString())
    await supabase
      .from('widget_build_jobs')
      .delete()
      .eq('status', 'error')
      .lt('updated_at', new Date(Date.now() - FAILED_RETENTION_MS).toISOString())

    // Activity rows the tick queued (Stats tab): a task has no waitUntil, so write them now.
    await flushWidgetActivity()
    return { result: summary }
  }
})
