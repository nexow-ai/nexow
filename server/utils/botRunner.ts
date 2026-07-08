// Execute one bot and persist the outcome — the shared step behind both the
// scheduled sweep (server/tasks/bots/tick.ts) and the manual /run route
// (server/api/bots/run.post.ts). Runs the (pure) executor, then writes the
// three server-authoritative effects with the service-role client: the bot's
// advanced state + schedule pointer, an append-only run record, and any emitted
// signals (which Realtime pushes to the user's widgets).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { executeBot, type AccountFetcher, type RunOutcome } from './botRuntime'
import { normalizeDeliveries } from '~/bots/contract'
import { decryptSecret } from './secretBox'
import { fetchOpenTrades } from './venueAccount'

type BotRow = Database['public']['Tables']['bots']['Row']

/** Build the account fetcher for a user: load the referenced cloud connection
 *  (owner-scoped), decrypt its credentials, and pull the venue's open trades. The
 *  decrypted token lives only for the duration of the fetch. */
export function makeAccountFetcher(supabase: SupabaseClient<Database>, userId: string): AccountFetcher {
  return async (spec) => {
    const connectionId = spec.source.connectionId
    if (!connectionId) throw new Error('No cloud connection set for this bot')
    const { data: conn, error } = await supabase
      .from('bot_connections')
      .select('provider_id, environment, account_id, secret_ciphertext, secret_iv')
      .eq('id', connectionId)
      .eq('user_id', userId)
      .single()
    if (error || !conn) throw new Error('Cloud connection not found — reconnect the broker')
    const credentials = JSON.parse(await decryptSecret(conn.secret_ciphertext, conn.secret_iv)) as Record<string, string>
    return fetchOpenTrades({
      providerId: conn.provider_id,
      environment: conn.environment,
      accountId: spec.source.account ?? conn.account_id,
      credentials
    })
  }
}

/** A malformed schedule shouldn't hot-loop the sweep; back off an hour instead. */
const BAD_SCHEDULE_BACKOFF_MS = 3_600_000

export interface PersistedRun {
  outcome: RunOutcome
  runId: string | null
  durationMs: number
}

/** Run `row` and persist its effects. `now` is the run's logical timestamp (unix
 *  ms). Never throws for a bot-level failure — the executor already folds
 *  those into an 'error' outcome; only a DB error propagates. */
export async function runAndPersistBot(
  supabase: SupabaseClient<Database>,
  row: BotRow,
  now: number
): Promise<PersistedRun> {
  const startedAt = new Date(now).toISOString()
  const t0 = Date.now()
  const outcome = await executeBot(
    { spec: row.spec, state: (row.state ?? {}) as Record<string, unknown>, schedule: row.schedule },
    { now, fetchAccount: makeAccountFetcher(supabase, row.user_id) }
  )
  const durationMs = Date.now() - t0
  const finishedAt = new Date().toISOString()
  const nextRunAt = new Date(now + (outcome.nextRunMs ?? BAD_SCHEDULE_BACKOFF_MS)).toISOString()

  // Advance state + schedule pointer + last-run bookkeeping.
  await supabase
    .from('bots')
    .update({
      state: outcome.state as unknown as Json,
      last_run_at: startedAt,
      last_status: outcome.status,
      last_error: outcome.error ?? null,
      next_run_at: nextRunAt,
      updated_at: finishedAt
    })
    .eq('id', row.id)

  // Append the run record.
  const { data: runRow } = await supabase
    .from('bot_runs')
    .insert({
      bot_id: row.id,
      user_id: row.user_id,
      started_at: startedAt,
      finished_at: finishedAt,
      status: outcome.status,
      duration_ms: durationMs,
      logs: outcome.logs as unknown as Json,
      error: outcome.error ?? null
    })
    .select('id')
    .single()

  // Emit signals — Realtime routes them by delivery (notify → alert inbox, bus →
  // widgets). A bot fans to a SET of targets, so fan OUT here: one signal row per
  // (signal × target), each stamped with a single delivery so the client bridge
  // can route it without joining back to the bot.
  const deliveries = normalizeDeliveries(row.delivery)
  if (outcome.signals.length && deliveries.length) {
    await supabase.from('bot_signals').insert(
      outcome.signals.flatMap((s) =>
        deliveries.map((delivery) => ({
          bot_id: row.id,
          user_id: row.user_id,
          topic: s.topic,
          payload: s.payload as unknown as Json,
          delivery
        }))
      )
    )
  }

  return { outcome, runId: runRow?.id ?? null, durationMs }
}
