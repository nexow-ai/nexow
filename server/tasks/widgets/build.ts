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

import { serviceRoleClient } from '../../utils/supabaseService'
import { executeBuildJob, markJobError, BUILD_LEASE_MS } from '../../utils/widgetBuildJobs'

// Builds are heavy (up to CODEGEN_TIMEOUT_MS each, run sequentially): bound one
// sweep well inside the scheduled invocation's wall budget; leftovers stay due and
// the next minute's sweep picks them up.
const BATCH = 3
const MAX_ATTEMPTS = 3
/**
 * Wall-clock budget for ONE sweep invocation.
 *
 * BATCH jobs run SEQUENTIALLY at up to CODEGEN_TIMEOUT_MS (120s) each, so a full batch could
 * need ~6 minutes — far longer than a scheduled invocation should hold. That mattered because
 * `attempts` was incremented at CLAIM time: if the Worker was evicted or cut short after
 * claiming, the counter had already advanced with ZERO work done, and three such evictions
 * exhausted MAX_ATTEMPTS and terminally marked a build "kept failing" without the model ever
 * having been called. Stopping before we claim work we cannot finish is what makes the attempt
 * counter mean "we tried" rather than "we looked at it".
 */
const SWEEP_BUDGET_MS = 150_000
// Settled jobs are kept briefly for status queries, then swept out.
const SETTLED_RETENTION_MS = 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'widgets:build',
    description: 'Re-run detached widget build jobs (client disconnected mid-build)'
  },
  async run() {
    const supabase = serviceRoleClient()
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
      error?: string
    } = {
      due: 0,
      ok: 0,
      failed: 0,
      requeued: 0
    }

    // The ISO timestamp is double-quoted: colons are reserved characters in
    // PostgREST's or= filter grammar and break the parse unquoted.
    const dueFilter = `status.eq.queued,and(status.eq.running,lease_until.lt."${nowIso}")`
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

    const startedAt = Date.now()
    for (const row of rows) {
      // Don't claim work this invocation cannot finish. A claim we abandon still costs the job
      // an attempt (see SWEEP_BUDGET_MS), and three abandoned claims terminally fail a build
      // the model was never called for. Leftovers stay due and the next minute picks them up.
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }
      // Optimistic claim: take the lease only if the job is still due. A raced
      // (already-claimed) job comes back empty and is skipped.
      //
      // NO `.or()` here: PostgREST v14 rejects logic-tree filters on UPDATE
      // (42703 "column does not exist" — verified live 2026-07-27; this claim
      // silently failed on every sweep until then, so detached builds were
      // never re-run). The SELECT already told us which dueFilter branch the
      // row satisfied — re-assert that branch with plain filters: a raced
      // claim flips status/lease, so any interleaving makes this UPDATE miss.
      const claimQuery = supabase
        .from('widget_build_jobs')
        .update({
          status: 'running',
          attempts: row.attempts + 1,
          lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
        })
        .eq('id', row.id)
        .is('cancelled_at', null)
      const { data: claimed, error: claimError } = await (
        row.status === 'queued'
          ? claimQuery.eq('status', 'queued')
          : claimQuery.eq('status', 'running').lt('lease_until', nowIso)
      ).select('id, attempts')
      if (claimError || !claimed?.length) continue

      const attempts = claimed[0]!.attempts
      if (attempts > MAX_ATTEMPTS) {
        await markJobError(supabase, row.id, 'build kept failing — retry from the widget chat')
        summary.failed++
        continue
      }

      try {
        await executeBuildJob(supabase, { ...row, attempts })
        summary.ok++
      } catch (err) {
        // Terminal on the last allowed attempt; otherwise back to the queue for the
        // next sweep (transient upstream failures usually clear within a minute).
        if (attempts >= MAX_ATTEMPTS) {
          await markJobError(supabase, row.id, err instanceof Error ? err.message : String(err))
          summary.failed++
        } else {
          await supabase
            .from('widget_build_jobs')
            .update({ status: 'queued', lease_until: null })
            .eq('id', row.id)
          summary.requeued++
        }
      }
    }

    // Reap BYOK markers whose browser went away. These are never CLAIMED (no key to run
    // them with) but they must not linger 'running' forever: every device would keep showing
    // "building…" and send()'s turn lock would keep the user out of their own widget. Marking
    // them errored is the honest outcome — the build really is gone — and the thread falls
    // back to its retryable "interrupted" card.
    const { data: reaped, error: reapError } = await supabase.rpc('reap_expired_byok_builds')
    if (reapError) console.warn('[widgets:build] byok reap failed', reapError.message)
    else if (typeof reaped === 'number' && reaped > 0) summary.reaped = reaped

    // Sweep out settled jobs past retention (best-effort).
    await supabase
      .from('widget_build_jobs')
      .delete()
      .in('status', ['done', 'error'])
      .lt('updated_at', new Date(Date.now() - SETTLED_RETENTION_MS).toISOString())

    return { result: summary }
  }
})
