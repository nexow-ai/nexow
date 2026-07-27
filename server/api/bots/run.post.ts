// Run a bot once, on demand. Two modes:
//   - { id }         run a SAVED bot now (a real manual run: persists state,
//                    a run record, and any signals) — the "Run now" button.
//   - { spec }       dry-run an UNSAVED spec (from the editor's preview) — executes
//                    against ephemeral state and returns the outcome WITHOUT
//                    persisting anything.
//
// This is the app's first authenticated route: it needs the caller's identity to
// scope the bot to its owner. Runs are keyless (no operator key, no stored
// secret), so it sits in the lighter `bot` guard scope, not behind the
// platform-codegen off-switch. Real orders/secrets are out of scope for Tier 1.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { runAndPersistBot, makeAccountFetcher } from '../../utils/botRunner'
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

  const { outcome, runId, durationMs, logs } = await runAndPersistBot(supabase, row, Date.now())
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
})
