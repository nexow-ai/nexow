// The deployed-agents sweep. Fired every minute by the same Cloudflare Cron
// Trigger as bots:tick / widgets:build (declared in wrangler.jsonc; Nitro's
// scheduledTasks maps the expression to this task). Claims due agent deployments —
// enabled, next_run_at reached, lease absent or expired — and runs each through
// executeAgentRun, which settles everything (credits, run record, schedule) itself.
//
// Claims follow the widgets:build discipline, not the bots one: optimistic per-row
// UPDATEs conditioned on the row still being due, a lease + heartbeat, an attempts
// cap, and a wall-clock budget so this invocation never claims a run it cannot
// finish (an abandoned claim still costs an attempt).

import { serviceRoleClient } from '../../utils/supabaseService'
import { executeAgentRun, AGENT_LEASE_MS } from '../../utils/agentRunner'

// Agent runs are heavy (up to AGENT_RUN_TIMEOUT_MS each, sequential): bound one
// sweep well inside the scheduled invocation's budget; leftovers stay due and the
// next minute's sweep picks them up.
const BATCH = 2
// Infrastructure retries only — a run-level failure settles itself and advances
// the schedule. Two dead claims in a row → skip this slot forward.
const MAX_ATTEMPTS = 2
const SWEEP_BUDGET_MS = 150_000
// Run history + signals retention (best-effort deletes each sweep).
const RUNS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const SIGNALS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'agents:tick',
    description: 'Run due deployed agents (scheduled + run-now)'
  },
  async run() {
    const nowIso = new Date().toISOString()
    const summary: {
      due: number
      ok: number
      failed: number
      skipped: number
      deferred?: number
      error?: string
    } = { due: 0, ok: 0, failed: 0, skipped: 0 }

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
    const leaseFree = `lease_until.is.null,lease_until.lt."${nowIso}"`
    const { data, error } = await supabase
      .from('agent_deployments')
      .select('*')
      .eq('enabled', true)
      // A migrated agent's widget app runs in its place now — never tick the
      // legacy row, whatever a later toggle does to `enabled`.
      .is('migrated_to', null)
      .lte('next_run_at', nowIso)
      .or(leaseFree)
      .order('next_run_at', { ascending: true })
      .limit(BATCH)

    if (error) {
      summary.error = error.message
      return { result: summary }
    }
    const rows = data ?? []
    summary.due = rows.length

    const startedAt = Date.now()
    for (const row of rows) {
      // Don't claim work this invocation cannot finish — an abandoned claim still
      // costs an attempt, and MAX_ATTEMPTS abandoned claims skip a slot the model
      // was never called for.
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }

      // Optimistic claim: take the lease only if the row is still due. A raced
      // (already-claimed) row comes back empty and is skipped.
      //
      // NO `.or()` here: PostgREST v14 rejects logic-tree filters on UPDATE
      // (42703 "column does not exist" — verified live). The SELECT above
      // already told us WHICH branch of "lease absent or expired" this row
      // satisfied, so re-assert that exact branch as a plain filter: a racer's
      // claim sets a fresh lease and a settle clears it/advances next_run_at,
      // so any state change between read and claim makes this UPDATE miss.
      const claimQuery = supabase
        .from('agent_deployments')
        .update({
          attempts: row.attempts + 1,
          lease_until: new Date(Date.now() + AGENT_LEASE_MS).toISOString()
        })
        .eq('id', row.id)
        .eq('enabled', true)
        .lte('next_run_at', nowIso)
      const { data: claimed, error: claimError } = await (
        row.lease_until === null
          ? claimQuery.is('lease_until', null)
          : claimQuery.lt('lease_until', nowIso)
      ).select('id, attempts')
      if (claimError || !claimed?.length) continue

      const attempts = claimed[0]!.attempts
      if (attempts > MAX_ATTEMPTS) {
        // The claim itself keeps dying (worker evictions). Skip this slot forward
        // rather than burning credits on a doomed minute; the next cadence slot
        // gets a fresh start.
        await supabase
          .from('agent_deployments')
          .update({
            next_run_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            attempts: 0,
            manual_requested: false,
            last_status: 'error',
            last_error: 'run kept getting interrupted — skipped forward',
            lease_until: null
          })
          .eq('id', row.id)
        summary.skipped++
        continue
      }

      try {
        await executeAgentRun(supabase, { ...row, attempts })
        summary.ok++
      } catch (err) {
        // Infrastructure failure mid-run: leave the row leased; the lease expires
        // and the next sweep retries (bounded by MAX_ATTEMPTS above).
        console.warn('[agents:tick] run failed', row.id, err instanceof Error ? err.message : err)
        summary.failed++
      }
    }

    // Retention (best-effort): old runs + signals age out.
    await supabase
      .from('agent_runs')
      .delete()
      .lt('started_at', new Date(Date.now() - RUNS_RETENTION_MS).toISOString())
    await supabase
      .from('agent_signals')
      .delete()
      .lt('created_at', new Date(Date.now() - SIGNALS_RETENTION_MS).toISOString())

    return { result: summary }
  }
})
