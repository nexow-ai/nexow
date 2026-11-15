// The detached Copilot-run sweep. Fired every minute by the same Cloudflare Cron
// Trigger as widgets:build / agents:tick (declared in wrangler.jsonc; Nitro's
// scheduledTasks maps the expression to this task). Claims runs whose browser went
// away — 'queued' (detached by the run route) or 'running' past their lease (the
// worker died) — and finishes each turn through executeCopilotRun, which RESUMES from
// the row's checkpoint and writes the settled answer into the conversation doc.
// Every signed-in device then just sees the finished chat.
//
// Claims follow the widgets:build discipline: optimistic per-row UPDATEs conditioned
// on the row still being due (no `.or()` on UPDATE — PostgREST rejects it), a lease
// with heartbeat, an attempts cap. Because attempts RESUME rather than restart, the
// cap bounds how many times a chronically dying attempt is retried, not how long a
// legitimately long turn may take: an attempt that ran out of clock after completing
// rounds is requeued by the runner itself and does not burn an attempt here.

import { serviceRoleClient } from '../../utils/supabaseService'
import { sweepOldLaneStops } from '../../utils/crewLaneStops'
import { sweepBrowserCalls } from '../../utils/copilotBrowserCalls'
import {
  COPILOT_RUN_LEASE_MS,
  conversationExists,
  executeCopilotRun,
  failCopilotRun,
  requeueCopilotRun
} from '../../utils/copilotRunner'

// Runs are heavy (a model loop with widget builds inside). Different conversations
// run concurrently; BATCH caps that.
const BATCH = 3
const MAX_ATTEMPTS = 4
const SWEEP_BUDGET_MS = 150_000
// Settled rows are kept briefly for status queries, then swept out.
const SETTLED_RETENTION_MS = 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'copilot:run',
    description: 'Finish detached Copilot runs (browser closed mid-turn)'
  },
  async run() {
    const nowIso = new Date().toISOString()
    const summary: { due: number, ok: number, failed: number, requeued: number, cancelled: number, deferred?: number, error?: string } = {
      due: 0,
      ok: 0,
      failed: 0,
      requeued: 0,
      cancelled: 0
    }

    let supabase
    try {
      supabase = serviceRoleClient()
    }
    catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }

    // The ISO timestamp is double-quoted: colons are reserved in PostgREST's or= grammar.
    const dueFilter = `status.eq.queued,and(status.eq.running,lease_until.lt."${nowIso}")`
    const { data, error } = await supabase
      .from('copilot_runs')
      .select('*')
      .or(dueFilter)
      .is('cancelled_at', null)
      .order('created_at', { ascending: true })
      .limit(BATCH)
    if (error) {
      summary.error = error.message
      return { result: summary }
    }
    const rows = data ?? []
    summary.due = rows.length

    // ── Claim phase: sequential, oldest first ─────────────────────────────
    const startedAt = Date.now()
    const claimed: typeof rows = []
    for (const row of rows) {
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }
      const claimQuery = supabase
        .from('copilot_runs')
        .update({
          status: 'running',
          attempts: row.attempts + 1,
          lease_until: new Date(Date.now() + COPILOT_RUN_LEASE_MS).toISOString()
        })
        .eq('id', row.id)
        .is('cancelled_at', null)
      const { data: got, error: claimError } = await (
        row.status === 'queued'
          ? claimQuery.eq('status', 'queued')
          : claimQuery.eq('status', 'running').lt('lease_until', nowIso)
      ).select('id, attempts')
      if (claimError || !got?.length) continue
      const attempts = got[0]!.attempts
      if (attempts > MAX_ATTEMPTS) {
        await failCopilotRun(supabase, row, 'interrupted', 'this turn kept getting interrupted — send it again')
        summary.failed++
        continue
      }
      claimed.push({ ...row, attempts, status: 'running' })
    }

    // ── Run phase: concurrent across conversations ─────────────────────────
    await Promise.allSettled(
      claimed.map(async (run) => {
        // A conversation deleted while its turn was queued has nowhere to land.
        if (!(await conversationExists(supabase, run.user_id, run.conversation_id))) {
          await supabase.from('copilot_runs').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null }).eq('id', run.id)
          summary.cancelled++
          return
        }
        try {
          const outcome = await executeCopilotRun(supabase, run, { route: 'task:copilot:run' })
          if (outcome.status === 'done') summary.ok++
          else if (outcome.status === 'requeued') summary.requeued++
          else if (outcome.status === 'cancelled') summary.cancelled++
          else summary.failed++
        } catch (err) {
          // Infrastructure failure mid-attempt: the checkpoint is on the row. Back to
          // the queue for the next sweep unless the attempt budget is spent.
          console.warn('[copilot:run] attempt failed', run.id, err instanceof Error ? err.message : err)
          if (run.attempts >= MAX_ATTEMPTS) {
            await failCopilotRun(supabase, run, 'interrupted', err instanceof Error ? err.message : String(err))
            summary.failed++
          } else {
            await requeueCopilotRun(supabase, run.id)
            summary.requeued++
          }
        }
      })
    )

    // Sweep out settled rows past retention (best-effort).
    await supabase
      .from('copilot_runs')
      .delete()
      .in('status', ['done', 'error', 'cancelled'])
      .lt('updated_at', new Date(Date.now() - SETTLED_RETENTION_MS).toISOString())
    // Per-lane Stops outlive their run by a day at most.
    await sweepOldLaneStops(supabase)
    // So do the app tools' browser calls (answers + the resume ledger).
    await sweepBrowserCalls(supabase)

    return { result: summary }
  }
})
