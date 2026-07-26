// Execute one bot and persist the outcome — the shared step behind both the
// scheduled sweep (server/tasks/bots/tick.ts) and the manual /run route
// (server/api/bots/run.post.ts). Runs the (pure) executor, then writes the
// three server-authoritative effects with the service-role client: the bot's
// advanced state + schedule pointer, an append-only run record, and any emitted
// signals (which Realtime pushes to the user's widgets).
//
// Delivery to the user's OWN database ('db') is handled here too, and unlike the
// other two targets it leaves no bot_signals row: the row in their table IS the
// delivery. See server/utils/botSink.ts.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { executeBot, type AccountFetcher, type RunLog, type RunOutcome } from './botRuntime'
import { normalizeDbSink, normalizeDeliveries } from '~/bots/contract'
import { decryptSecret, keyFingerprint } from './secretBox'
import { fetchOpenTrades } from './venueAccount'
import { toSinkRows, writeSinkRows } from './botSink'

type BotRow = Database['public']['Tables']['bots']['Row']

/** A stored cloud connection with its credentials decrypted for this call only. */
interface OpenedConnection {
  providerId: string
  environment: string | null
  accountId: string | null
  credentials: Record<string, string>
}

/** Load an owner-scoped cloud connection and decrypt its credentials. Shared by the
 *  account fetcher (Tier-2 brokers) and the database sink — both need exactly this,
 *  including the same decryption-failure diagnosis. The plaintext lives only for
 *  the duration of the caller's operation. */
async function openCloudConnection(
  supabase: SupabaseClient<Database>,
  userId: string,
  connectionId: string
): Promise<OpenedConnection> {
  const { data: conn, error } = await supabase
    .from('bot_connections')
    .select('provider_id, environment, account_id, secret_ciphertext, secret_iv')
    .eq('id', connectionId)
    .eq('user_id', userId)
    .single()
  if (error || !conn) throw new Error('Cloud connection not found — reconnect it in the Bots panel')
  // bot_connections is sealed with the SAME NUXT_SECRETS_KEY as the vault, so it
  // inherits the same trap: a deployment configured with different key material
  // fails here with a bare WebCrypto auth-tag error that names nothing. Say which
  // key this runner holds so the run log points at the misconfiguration.
  try {
    return {
      providerId: conn.provider_id,
      environment: conn.environment,
      accountId: conn.account_id,
      credentials: JSON.parse(await decryptSecret(conn.secret_ciphertext, conn.secret_iv)) as Record<string, string>
    }
  } catch {
    const fp = await keyFingerprint()
    throw new Error(
      `Could not decrypt this cloud connection — it was sealed with a different server key than this deployment holds (${fp || 'none configured'}). `
      + 'Reconnect it here, or align NUXT_SECRETS_KEY across deployments.'
    )
  }
}

/** Build the account fetcher for a user: load the referenced cloud connection
 *  (owner-scoped), decrypt its credentials, and pull the venue's open trades. The
 *  decrypted token lives only for the duration of the fetch. */
export function makeAccountFetcher(supabase: SupabaseClient<Database>, userId: string): AccountFetcher {
  return async (spec) => {
    const connectionId = spec.source.connectionId
    if (!connectionId) throw new Error('No cloud connection set for this bot')
    const conn = await openCloudConnection(supabase, userId, connectionId)
    return fetchOpenTrades({
      providerId: conn.providerId,
      environment: conn.environment,
      accountId: spec.source.account ?? conn.accountId,
      credentials: conn.credentials
    })
  }
}

/** Deliver this run's signals to the bot's database sink, returning log lines for
 *  the run record. Never throws: a sink that is unreachable, misconfigured or
 *  rejecting rows must not cost the user the inbox/widget deliveries that already
 *  succeeded, nor mark an otherwise-healthy run as failed. The failure is loud in
 *  the run log instead — where Mission Control and the run timeline surface it. */
async function deliverToDbSink(
  supabase: SupabaseClient<Database>,
  row: BotRow,
  outcome: RunOutcome,
  now: number
): Promise<RunLog[]> {
  const sink = normalizeDbSink(row.db_sink)
  if (!sink) {
    return [{ level: 'error', message: 'db delivery is wired but no valid destination table is set', time: now }]
  }
  const rows = toSinkRows(row.id, outcome.signals, new Date(now).toISOString())
  if (!rows.length) return []
  try {
    const conn = await openCloudConnection(supabase, row.user_id, sink.connectionId)
    const written = await writeSinkRows({
      providerId: conn.providerId,
      credentials: conn.credentials,
      table: sink.table,
      rows
    })
    return [{ level: 'log', message: `db: wrote ${written} row(s) to ${sink.table}`, time: now }]
  } catch (err) {
    const message = err instanceof Error ? err.message : 'database write failed'
    return [{ level: 'error', message: `db sink (${sink.table}): ${message}`, time: now }]
  }
}

/** A malformed schedule shouldn't hot-loop the sweep; back off an hour instead. */
const BAD_SCHEDULE_BACKOFF_MS = 3_600_000

export interface PersistedRun {
  outcome: RunOutcome
  runId: string | null
  durationMs: number
  /** The executor's logs PLUS whatever delivery added (the db sink writes here).
   *  Callers should surface this rather than `outcome.logs`, which stops at the
   *  processor and so would hide a failing sink from a manual "Run now". */
  logs: RunLog[]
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

  const deliveries = normalizeDeliveries(row.delivery)
  // The database sink is delivered inline (before the run is recorded) so its
  // outcome lands in this run's logs — a silently failing sink would otherwise be
  // invisible. The run isn't finished until delivery is, so it counts toward the
  // duration.
  const logs: RunLog[] = deliveries.includes('db')
    ? [...outcome.logs, ...(await deliverToDbSink(supabase, row, outcome, now))]
    : outcome.logs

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
      logs: logs as unknown as Json,
      error: outcome.error ?? null
    })
    .select('id')
    .single()

  // Emit signals — Realtime routes them by delivery (notify → alert inbox, bus →
  // widgets). A bot fans to a SET of targets, so fan OUT here: one signal row per
  // (signal × target), each stamped with a single delivery so the client bridge
  // can route it without joining back to the bot.
  //
  // 'db' is excluded: it was already delivered above, into the user's own table.
  // Writing a bot_signals row for it would put a signal the inbox must ignore in
  // front of the Realtime bridge, for no reader.
  const signalTargets = deliveries.filter((d) => d !== 'db')
  if (outcome.signals.length && signalTargets.length) {
    await supabase.from('bot_signals').insert(
      outcome.signals.flatMap((s) =>
        signalTargets.map((delivery) => ({
          bot_id: row.id,
          user_id: row.user_id,
          topic: s.topic,
          payload: s.payload as unknown as Json,
          delivery
        }))
      )
    )
  }

  return { outcome, runId: runRow?.id ?? null, durationMs, logs }
}
