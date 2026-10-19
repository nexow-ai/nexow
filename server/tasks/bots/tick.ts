// The bots scheduler sweep. Fired every minute by a Cloudflare Cron Trigger
// (declared in wrangler.jsonc; Nitro's scheduledTasks wires this task to the
// Worker's scheduled() handler). Claims the enabled bots that are due — next_run_at
// reached, lease absent or expired — and runs each through runAndPersistBot, which
// settles everything (state, run record, signals, schedule, failure streak) itself.
//
// Per-bot intervals are enforced by the next_run_at pointer, so a 15m bot only
// actually runs every 15m even though the sweep fires each minute.
//
// Claims follow the same discipline as widgets:build and agents:tick: optimistic
// per-row UPDATEs conditioned on the row still being due, a lease, an attempts cap,
// and a wall-clock budget so this invocation never claims a bot it cannot finish
// (an abandoned claim still costs an attempt). Without the claim, a sweep whose
// fetches straddled the minute boundary was still running when the next cron fired
// and BOTH invocations ran the same bots — duplicate webhook POSTs, duplicate rows
// in the user's database, duplicate pushes, and a processor state advanced twice
// from one input.
//
// Uses the service-role client (no request event here) and runs sequentially,
// isolating each bot so one failure can't abort the sweep.

import { serviceRoleClient } from '../../utils/supabaseService'
import { runAndPersistBot, claimBot } from '../../utils/botRunner'
import { scheduleToMs } from '~/bots/contract'

// Bound one sweep so a backlog can't blow the scheduled invocation's budget;
// leftovers stay due and are picked up on the next minute's sweep. Bots are much
// lighter than agent runs (a keyless fetch plus a pure processor), so the batch is
// wide — but every bot in it is still bounded by the deadlines in botRuntime.
const BATCH = 50

// Infrastructure retries only. A run-level failure settles itself (and backs the
// bot off); this counts claims that were taken and never settled — a Worker
// eviction mid-run. Three dead claims in a row and we skip the slot forward rather
// than re-claiming the same bot every minute forever.
const MAX_ATTEMPTS = 3

/** Wall-clock budget for ONE sweep invocation. Cron invocations get generous wall
 *  clock, but a claim this sweep abandons costs the bot an attempt — so stop
 *  claiming well before the end and let the next minute take the rest. */
const SWEEP_BUDGET_MS = 150_000

/** How far forward to push a bot whose claims keep dying, so it stops consuming a
 *  slot in every sweep. Its own cadence, floored — a 1m bot shouldn't come back in
 *  a minute to be evicted again. */
const STUCK_SKIP_FLOOR_MS = 10 * 60 * 1000

// Retention. bot_runs grows at (bots × runs/day) forever — 50 bots at 15m is
// ~4,800 rows a day — and nothing ever pruned it. Signals are shorter-lived: the
// inbox reads the last 100 and widgets consume them live.
const RUNS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const SIGNALS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'bots:tick',
    description: 'Run due bots (Tier-1 processors)'
  },
  async run() {
    const nowIso = new Date().toISOString()
    const summary: {
      due: number
      ok: number
      failed: number
      /** Claims lost to a racing sweep — the lease doing its job. */
      raced: number
      /** Bots skipped forward because their claims keep dying. */
      stuck: number
      /** Due bots left for the next sweep because this one ran out of wall clock. */
      deferred?: number
      /** Bots auto-paused by this sweep after a long losing streak. */
      paused?: number
      error?: string
    } = { due: 0, ok: 0, failed: 0, raced: 0, stuck: 0 }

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
      .from('bots')
      .select('*')
      .eq('enabled', true)
      // A migrated bot is already paused (pause_reason 'migrated'), but its widget
      // app runs in its place now — never tick it, whatever a later toggle does.
      .is('migrated_to', null)
      .lte('next_run_at', nowIso)
      .or(leaseFree)
      .order('next_run_at', { ascending: true })
      .limit(BATCH)

    if (error) {
      // A deployment whose migration 0112 hasn't been applied has no lease_until
      // column, and PostgREST answers 42703. Bots then stop, which is the SAFE
      // failure: running them without the claim columns would leave every settle
      // write failing too, so nothing would advance and each due bot would re-run —
      // and re-deliver — every single minute. Name the fix in the log instead.
      if (error.code === '42703') {
        console.warn('[bots:tick] schema is behind the code — apply migration 0112 (bots resilience)')
      }
      summary.error = error.message
      return { result: summary }
    }
    const rows = data ?? []
    summary.due = rows.length

    const startedAt = Date.now()
    for (const row of rows) {
      // Don't claim work this invocation cannot finish: an abandoned claim costs an
      // attempt, and MAX_ATTEMPTS of those skip a slot the bot never actually ran.
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred = (summary.deferred ?? 0) + 1
        continue
      }

      const attempts = await claimBot(supabase, row, { nowIso, requireDue: true })
      if (attempts === null) {
        // A racing sweep got there first, or the owner paused/rescheduled the bot
        // between the SELECT and the claim. Either way it isn't ours to run.
        summary.raced++
        continue
      }

      if (attempts > MAX_ATTEMPTS) {
        // The claim itself keeps dying (Worker evictions). Skip the slot forward
        // rather than burning every sweep on a bot that never finishes.
        const skipMs = Math.max(scheduleToMs(row.schedule) ?? STUCK_SKIP_FLOOR_MS, STUCK_SKIP_FLOOR_MS)
        await supabase
          .from('bots')
          .update({
            next_run_at: new Date(Date.now() + skipMs).toISOString(),
            attempts: 0,
            lease_until: null,
            last_status: 'error',
            last_error: 'run kept getting interrupted — skipped forward'
          })
          .eq('id', row.id)
        summary.stuck++
        continue
      }

      try {
        const { outcome, autoPaused } = await runAndPersistBot(supabase, { ...row, attempts }, Date.now())
        if (outcome.status === 'error') summary.failed++
        else summary.ok++
        if (autoPaused) summary.paused = (summary.paused ?? 0) + 1
      } catch (err) {
        // A DB error for one bot shouldn't abort the whole sweep. The claim stays
        // until its lease expires, then the next sweep retries — bounded by
        // MAX_ATTEMPTS above.
        console.warn('[bots:tick] run failed', row.id, err instanceof Error ? err.message : err)
        summary.failed++
      }
    }

    // Retention (best-effort): old runs + signals age out. Failures here are not
    // worth failing a sweep over — the next one tries again.
    await supabase
      .from('bot_runs')
      .delete()
      .lt('started_at', new Date(Date.now() - RUNS_RETENTION_MS).toISOString())
    await supabase
      .from('bot_signals')
      .delete()
      .lt('created_at', new Date(Date.now() - SIGNALS_RETENTION_MS).toISOString())

    // A sweep's return value goes nowhere an operator can see it. Workers
    // observability keeps logs, so surface the sweeps that went badly — and only
    // those: a line a minute saying "12 ok" is noise that hides this one.
    if (summary.failed || summary.stuck || summary.deferred || summary.paused) {
      console.warn('[bots:tick]', JSON.stringify(summary))
    }

    return { result: summary }
  }
})
