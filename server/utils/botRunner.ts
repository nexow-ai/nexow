// Execute one bot and persist the outcome — the shared step behind both the
// scheduled sweep (server/tasks/bots/tick.ts) and the manual /run route
// (server/api/bots/run.post.ts). Runs the (pure) executor, then writes the
// three server-authoritative effects with the service-role client: the bot's
// advanced state + schedule pointer, an append-only run record, and any emitted
// signals (which Realtime pushes to the user's widgets).
//
// Delivery to the user's OWN database ('db') is handled here too, and unlike the
// other two targets it leaves no bot_signals row: the row in their table IS the
// delivery. See server/utils/widgetApps/connectionSink.ts.
//
// This module also owns the CLAIM (claimBot/releaseBot) and the failure policy —
// backoff, and the auto-pause that stops a broken bot from failing forever in
// silence. Both callers claim before they run, so a bot has exactly one runner even
// when a slow sweep overlaps the next minute's cron trigger.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { executeBot, type AccountFetcher, type RunLog, type RunOutcome } from './botRuntime'
import { normalizeDbSink, normalizeDeliveries, normalizeWebhookSink } from '~/bots/contract'
import { nextRunDelayMs, shouldAutoPause } from '~/bots/health'
import { openCloudConnection } from './widgetApps/ownerConnections'
import { fetchOpenTrades } from './venueAccount'
import { toSinkRows, writeSinkRows } from './widgetApps/connectionSink'
import { pushToUser } from './pushSender'
import { withDeadline } from './withDeadline'
import type { EmittedSignal } from '~/bots/contract'

type BotRow = Database['public']['Tables']['bots']['Row']

/**
 * How long a claim on a bot is good for.
 *
 * Sized to outlast the worst legal run — a 20s source fetch plus the delivery
 * budget below plus the persistence writes — with room to spare, because the cost
 * of a lease that is too SHORT is the exact bug the lease exists to prevent: the
 * next minute's sweep re-claiming a bot that is still running and delivering its
 * signals a second time. The cost of one that's too long is only a delayed retry
 * after a Worker eviction.
 */
export const BOT_LEASE_MS = 90_000

/** Total wall clock one run may spend POSTing to a webhook sink, across all of its
 *  signals. A processor that emits fifty signals into a slow endpoint would
 *  otherwise hold the sweep for fifty × the per-request timeout. */
export const WEBHOOK_BUDGET_MS = 15_000

/** Deadline for the database sink write (connect + insert). The pg driver has its
 *  own connect/statement timeouts; ClickHouse goes over $fetch, which does not. */
export const DB_SINK_TIMEOUT_MS = 20_000

/**
 * Take the lease on one bot, so exactly one runner executes it.
 *
 * Both callers go through here: the sweep (which claims what is due) and the
 * manual "Run now" route (which claims a specific bot, due or not). Before this
 * existed, a sweep whose fetches straddled the minute boundary was still running
 * when the next cron fired, both invocations saw the same rows as due — next_run_at
 * only advances when a run FINISHES — and the bot ran twice: two webhook POSTs, two
 * rows in the user's table, two pushes, and a processor state advanced twice from
 * one input.
 *
 * The claim is an optimistic UPDATE conditioned on the row still being unclaimed,
 * so a racing sweep's UPDATE matches zero rows and it backs off.
 *
 * NO `.or()` here: PostgREST rejects logic-tree filters on UPDATE (42703 — this
 * is the same trap documented in widgets/build.ts). The caller's SELECT already
 * told us WHICH branch of "lease absent or expired" the row satisfied, so re-assert
 * that exact branch as a plain filter.
 *
 * @returns the post-claim attempt count, or null when the claim was lost.
 */
export async function claimBot(
  supabase: SupabaseClient<Database>,
  row: Pick<BotRow, 'id' | 'lease_until' | 'attempts'>,
  opts: { nowIso: string; requireDue?: boolean }
): Promise<number | null> {
  let query = supabase
    .from('bots')
    .update({
      attempts: (row.attempts ?? 0) + 1,
      lease_until: new Date(Date.now() + BOT_LEASE_MS).toISOString()
    })
    .eq('id', row.id)

  // The scheduled path must not claim a bot that was paused or already advanced
  // between the SELECT and here. The manual path deliberately skips both: "Run now"
  // is how a user tests a bot that is paused or not due for another hour.
  if (opts.requireDue) query = query.eq('enabled', true).lte('next_run_at', opts.nowIso)

  const { data, error } = await (
    row.lease_until === null ? query.is('lease_until', null) : query.lt('lease_until', opts.nowIso)
  ).select('id, attempts')

  if (error || !data?.length) return null
  return data[0]!.attempts
}

/** Hand a bot back without running it (claim taken, work not done). Leaves
 *  next_run_at alone so it stays due for the next sweep. */
export async function releaseBot(supabase: SupabaseClient<Database>, id: string): Promise<void> {
  await supabase.from('bots').update({ lease_until: null }).eq('id', id)
}

/**
 * Render a run's signals as one lock-screen line.
 *
 * Deliberately shallow: a signal payload is arbitrary processor output, and a
 * notification body is not the place to unpack it. The topic plus a couple of
 * scalar fields is enough to tell the user WHICH bot fired and roughly why —
 * the inbox and the widget have the detail. clampPushText in the payload
 * builder does the final trimming.
 */
export function summarizeSignalsForPush(signals: EmittedSignal[]): string {
  const first = signals[0]
  if (!first) return ''
  const scalars = Object.entries(first.payload)
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${v}`)
  const head = scalars.length ? `${first.topic} — ${scalars.join(', ')}` : first.topic
  return signals.length > 1 ? `${head} (+${signals.length - 1} more)` : head
}

/** Push one summary line for a run's notify-signals. Never throws: an alert that
 *  couldn't be pushed must not fail the run that produced it — the signal rows
 *  are already written, so the inbox has it either way. */
async function notifyByPush(
  supabase: SupabaseClient<Database>,
  row: BotRow,
  signals: EmittedSignal[]
): Promise<void> {
  try {
    await pushToUser(supabase, row.user_id, {
      title: row.title || 'Bot alert',
      body: summarizeSignalsForPush(signals),
      topic: 'alerts',
      // Collapse per bot: the phone shows this bot's LATEST alert, not a stack
      // of every run it has ever made.
      tag: `bot:${row.id}`,
      url: '/?account=notices',
      data: { botId: row.id }
    })
  } catch {
    /* push is best-effort */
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
    const written = await withDeadline(
      writeSinkRows({
        providerId: conn.providerId,
        credentials: conn.credentials,
        table: sink.table,
        rows
      }),
      DB_SINK_TIMEOUT_MS,
      `database didn't answer within ${Math.round(DB_SINK_TIMEOUT_MS / 1000)}s`
    )
    return [{ level: 'log', message: `db: wrote ${written} row(s) to ${sink.table}`, time: now }]
  } catch (err) {
    const message = err instanceof Error ? err.message : 'database write failed'
    return [{ level: 'error', message: `db sink (${sink.table}): ${message}`, time: now }]
  }
}

/** One POST must not stall the whole sweep behind a slow endpoint. */
const WEBHOOK_TIMEOUT_MS = 5_000

/** Injectable for tests; defaults to global fetch. */
export type WebhookPoster = typeof fetch

/** POST this run's signals to the bot's webhook sink, one request per signal,
 *  returning log lines for the run record. Same contract as the db sink: never
 *  throws — an unreachable or rejecting endpoint is loud in the run log but must
 *  not cost the user the deliveries that already succeeded. The stored URL is
 *  untrusted, so it's re-validated (https-only, no private hosts) on every run. */
export async function deliverToWebhook(
  row: Pick<BotRow, 'id' | 'title' | 'webhook_sink'>,
  outcome: Pick<RunOutcome, 'signals'>,
  now: number,
  post: WebhookPoster = fetch
): Promise<RunLog[]> {
  const sink = normalizeWebhookSink(row.webhook_sink)
  if (!sink) {
    return [{ level: 'error', message: 'webhook delivery is wired but no valid HTTPS URL is set', time: now }]
  }
  if (!outcome.signals.length) return []
  const logs: RunLog[] = []
  let sent = 0
  const deadline = Date.now() + WEBHOOK_BUDGET_MS
  for (const [index, s] of outcome.signals.entries()) {
    // Out of budget: stop, and SAY how many didn't go. A silent truncation here
    // would read as a clean run in the timeline while the endpoint never heard
    // about half the signals.
    if (Date.now() > deadline) {
      logs.push({
        level: 'error',
        message: `webhook: out of time after ${sent} of ${outcome.signals.length} signal(s) — ${outcome.signals.length - index} not sent`,
        time: now
      })
      break
    }
    try {
      const res = await post(sink.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          botId: row.id,
          bot: row.title,
          topic: s.topic,
          firedAt: new Date(now).toISOString(),
          payload: s.payload
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
      })
      if (res.ok) sent++
      else logs.push({ level: 'error', message: `webhook: endpoint answered ${res.status}`, time: now })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'request failed'
      logs.push({ level: 'error', message: `webhook: ${message}`, time: now })
    }
  }
  if (sent) logs.push({ level: 'log', message: `webhook: posted ${sent} signal(s)`, time: now })
  return logs
}

export interface PersistedRun {
  outcome: RunOutcome
  runId: string | null
  durationMs: number
  /** The executor's logs PLUS whatever delivery added (the db sink writes here).
   *  Callers should surface this rather than `outcome.logs`, which stops at the
   *  processor and so would hide a failing sink from a manual "Run now". */
  logs: RunLog[]
  /** Consecutive failed runs after this one (0 when it succeeded). */
  consecutiveFailures: number
  /** True when this run's failure was the one that tripped the auto-pause. */
  autoPaused: boolean
}

/**
 * Tell the user their bot was auto-paused.
 *
 * A bot that quietly stops is the worst outcome of the whole feature: the user
 * believes something is watching the market for them and nothing is. So the pause
 * is announced on both surfaces that survive a closed tab — a notify signal (the
 * alert inbox, where the bot's own alerts land) and a push — regardless of how the
 * bot's own delivery is configured. This is a message ABOUT the bot, not a signal
 * FROM it.
 *
 * Never throws: the pause itself is already persisted, and failing to announce it
 * must not fail the run that recorded it.
 */
async function announceAutoPause(
  supabase: SupabaseClient<Database>,
  row: BotRow,
  failures: number,
  error: string | null
): Promise<void> {
  try {
    await supabase.from('bot_signals').insert({
      bot_id: row.id,
      user_id: row.user_id,
      topic: 'bot.paused',
      payload: { reason: 'failing', failures, error, bot: row.title } as unknown as Json,
      delivery: 'notify'
    })
  } catch {
    /* the inbox copy is best-effort */
  }
  try {
    await pushToUser(supabase, row.user_id, {
      title: row.title || 'Bot paused',
      body: `Paused after ${failures} failed runs — ${error ?? 'see the run log'}`,
      topic: 'alerts',
      tag: `bot:${row.id}`,
      url: '/?account=notices',
      data: { botId: row.id, paused: true }
    })
  } catch {
    /* push is best-effort */
  }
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
  // Server-side deliveries (db sink, webhook) happen inline — before the run is
  // recorded — so their outcome lands in this run's logs; a silently failing sink
  // would otherwise be invisible. The run isn't finished until delivery is, so
  // they count toward the duration.
  const logs: RunLog[] = [
    ...outcome.logs,
    ...(deliveries.includes('db') ? await deliverToDbSink(supabase, row, outcome, now) : []),
    ...(deliveries.includes('webhook') ? await deliverToWebhook(row, outcome, now) : [])
  ]

  const durationMs = Date.now() - t0
  const finishedAt = new Date().toISOString()

  // Failure streak → backoff → eventually a pause. A bot pointed at a symbol that
  // got delisted, or a webhook whose host is gone, used to fail at full cadence
  // forever: every minute, all day, with nothing but a red badge to show for it.
  // Now each consecutive failure doubles the wait (capped — see app/bots/health.ts),
  // and a bot that keeps failing past the cap is paused and the user is told.
  const failed = outcome.status === 'error'
  const consecutiveFailures = failed ? (row.consecutive_failures ?? 0) + 1 : 0
  // `row.enabled` gates the pause: "Run now" on an already-paused bot is how a user
  // TESTS a fix, and a failed test must not re-announce a pause they already know
  // about (or re-pause a bot they haven't resumed yet).
  const autoPaused = failed && row.enabled && shouldAutoPause(consecutiveFailures)
  const nextRunAt = new Date(
    now + nextRunDelayMs({ intervalMs: outcome.nextRunMs, status: outcome.status, consecutiveFailures })
  ).toISOString()

  if (autoPaused) {
    logs.push({
      level: 'error',
      message: `paused after ${consecutiveFailures} consecutive failures — fix the bot and resume it`,
      time: now
    })
  }

  // Advance state + schedule pointer + last-run bookkeeping, and RELEASE THE CLAIM:
  // attempts back to 0 (this attempt did real work) and the lease cleared, so the
  // next sweep can pick the bot up the moment it's due again.
  await supabase
    .from('bots')
    .update({
      state: outcome.state as unknown as Json,
      last_run_at: startedAt,
      last_status: outcome.status,
      last_error: outcome.error ?? null,
      next_run_at: nextRunAt,
      consecutive_failures: consecutiveFailures,
      attempts: 0,
      lease_until: null,
      updated_at: finishedAt,
      ...(outcome.status === 'ok' ? { last_ok_at: finishedAt } : {}),
      ...(autoPaused ? { enabled: false, pause_reason: 'failing', paused_at: finishedAt } : {})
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
  // 'db' and 'webhook' are excluded: they were already delivered above (into the
  // user's own table / to their endpoint). Writing a bot_signals row for them
  // would put a signal the inbox must ignore in front of the Realtime bridge,
  // for no reader.
  const signalTargets = deliveries.filter((d) => d !== 'db' && d !== 'webhook')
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

  // Web Push is what makes 'notify' delivery worth anything: the alert inbox and
  // the Realtime bridge both need a tab open, and the whole point of a bot that
  // watches a market at 3am is that nobody is watching it. Fired only for
  // 'notify' (a 'bus' signal is for widgets, not for a human), and only for the
  // FIRST signal of a run — a processor that emits twenty rows should light up
  // the phone once, and the inbox holds the rest.
  if (signalTargets.includes('notify') && outcome.signals.length) {
    await notifyByPush(supabase, row, outcome.signals)
  }

  if (autoPaused) await announceAutoPause(supabase, row, consecutiveFailures, outcome.error ?? null)

  return { outcome, runId: runRow?.id ?? null, durationMs, logs, consecutiveFailures, autoPaused }
}
