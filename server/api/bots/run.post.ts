// Run a bot once, on demand. Two modes:
//   - { id }         run a SAVED bot now (a real manual run: persists state,
//                    a run record, and any signals) — the "Run now" button.
//   - { spec }       dry-run an UNSAVED spec (from the editor's preview) — executes
//                    against ephemeral state and returns the outcome WITHOUT
//                    persisting anything.
//
// A saved run takes the same lease as the scheduled sweep (server/utils/botRunner
// claimBot), so pressing "Run now" while the scheduler is mid-run on that bot
// answers 409 instead of running it twice.
//
// This is the app's first authenticated route: it needs the caller's identity to
// scope the bot to its owner. Runs are keyless (no operator key, no stored
// secret), so it sits in the lighter `bot` guard scope, not behind the
// platform-codegen off-switch. Real orders/secrets are out of scope for Tier 1.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { runAndPersistBot, makeAccountFetcher, claimBot, releaseBot } from '../../utils/botRunner'
import { executeBot } from '../../utils/botRuntime'

interface RunBody {
  id?: string
  spec?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to run bots' })
  const userId = authUserId(user)

  const body = await readBody<RunBody>(event)

  // Inline dry-run: execute the given spec against empty state, persist nothing.
  // Inject the account fetcher so an account (Tier-2) spec can be previewed too.
  if (body?.spec !== undefined && !body?.id) {
    const supabase = serviceRoleClient()
    const outcome = await executeBot(
      { spec: body.spec, state: {}, schedule: '15m' },
      { now: Date.now(), fetchAccount: makeAccountFetcher(supabase, userId) }
    )
    return { mode: 'dry-run', status: outcome.status, signals: outcome.signals, logs: outcome.logs, error: outcome.error ?? null }
  }

  const id = (body?.id ?? '').trim()
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Missing bot id or spec' })

  const supabase = serviceRoleClient()
  const { data: row, error } = await supabase
    .from('bots')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .single()
  if (error || !row) throw createError({ statusCode: 404, statusMessage: 'Bot not found' })

  // Migrated: its widget app runs in its place, and running the legacy row too
  // would deliver every signal twice. Point the caller at the widget instead.
  if (row.migrated_to) {
    throw createError({
      statusCode: 409,
      statusMessage: 'This bot was converted to a widget app — run it from there',
      data: { reason: 'migrated', widgetId: row.migrated_to }
    })
  }

  // Take the same lease the sweep takes. "Run now" pressed while the scheduler is
  // mid-run on the same bot would otherwise deliver everything twice and settle two
  // states from one input — and the second settle would win, silently discarding
  // the first run's state. Losing the claim is not an error the user caused, so it
  // answers 409 with something they can act on: wait a moment.
  const nowIso = new Date().toISOString()
  const attempts = await claimBot(supabase, row, { nowIso })
  if (attempts === null) {
    throw createError({ statusCode: 409, statusMessage: 'This bot is already running — try again in a moment' })
  }

  try {
    const { outcome, runId, durationMs, logs } = await runAndPersistBot(
      supabase,
      { ...row, attempts },
      Date.now()
    )
    return {
      mode: 'run',
      runId,
      durationMs,
      status: outcome.status,
      signals: outcome.signals,
      // The persisted logs, not outcome.logs — so a failed database delivery shows up
      // in the "Run now" result instead of only in the run record.
      logs,
      error: outcome.error ?? null
    }
  } catch (err) {
    // runAndPersistBot only throws on infrastructure failure, and it settles (which
    // releases the lease) as its last step — so an escape here means the lease is
    // still held by a run that will never finish. Hand it back rather than making
    // the user wait out BOT_LEASE_MS to press the button again.
    await releaseBot(supabase, row.id).catch(() => {})
    throw err
  }
})
