// Failed and stopped turns: classify the error, record the failed turn in the chat from its
// checkpoint, and resume it on Retry. See server/utils/widgetBuildJobs.ts.

import type { Json } from '~/types/database.types'
import type { WidgetChatMessage } from '~/widgets/db'
import { CHAT_MAX_ROUNDS } from '../../app/codegen/widgetToolLoop'
import { capTurnEvents, type WidgetTurnEvent } from '../../app/codegen/turnEvents'
import { totalTokens } from '../../app/codegen/usage'
import { operatorFundsFailure } from '../../app/codegen/credits'
import { newId } from '../../app/widgets/db/prune'
import { WIDGET_CHILD_SEP } from '../../app/sync/docTypes'
import { parseTeamMode } from '../../app/codegen/teamMode'
import { pgSafe } from '../../app/sync/pgSafe'
import type { BuildCheckpoint, Db, WidgetBuildPayload } from './types'
import { freshLoopCheckpoint, isBuildCheckpoint } from './checkpoint'
import { PARKED_LEASE_MS, markJobError } from './jobs'
import { resumeNoteFor } from './slicePolicy'
import { readWidgetDoc } from './persist'

// ── Failed turns: kept, shown, and resumable ────────────────────────────────────────
//
// A build that gives up used to leave NOTHING in the chat: the job row went 'error', the
// thread ended on the user's message, and every device synthesized an empty "interrupted"
// card — the reasoning, the prose, the tool rows, the agents' logs and the files written,
// sometimes an hour and a lot of money of work, were visible nowhere, and Retry started the
// request over from scratch. Now the failed turn is written into the chat from its last
// checkpoint, the row keeps that checkpoint, and Retry continues from it.

/** Provider-side trouble (operator funds, rate limits, an overloaded API): the user did
 *  nothing wrong and the card says "try again shortly" — see aiProviderError. */
const PROVIDER_TROUBLE = /credit balance is too low|exceeds your available credits|billing_error|insufficient.*quota|exceeded your current quota|overloaded|rate.?limit|\b(429|5\d\d)\b/i

/**
 * A failure no retry can clear: the AI account Nexow pays with cannot cover the request at
 * all (OpenRouter's 402 `weight_exceeds_budget`). Nothing changes until someone tops that
 * account up, so retrying spent up to three slices — a quarter of an hour of a build sitting
 * on "retrying" — before the user heard anything. Fail it at once instead; the card says
 * the provider was at fault and nothing was charged.
 */
export function isTerminalUpstream(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '')
  return operatorFundsFailure(message) === 'empty'
}

/** An upstream failure that a retry a little later can clear: a 429, a 5xx (529 overloaded
 *  included) the SDK's own retries did not, or a connection that dropped. Our own H3 errors
 *  (statusCode, no `status`) — a 402, a refused request — are not. */
export function isTransientUpstream(err: unknown): boolean {
  const e = (err ?? {}) as { status?: unknown; name?: unknown }
  if (typeof e.status === 'number') return e.status === 429 || e.status >= 500
  return e.name === 'APIConnectionError' || e.name === 'APIConnectionTimeoutError'
}

/** The provider's own sentence out of a raw SDK error (`400 {"type":"error",…}`), capped. */
export function buildFailureDetail(message: string): string {
  const nested = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(message)
  let text = message
  if (nested) {
    try {
      text = JSON.parse(`"${nested[1]}"`) as string
    } catch {
      text = nested[1]!
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > 300 ? `${text.slice(0, 299)}…` : text
}

/** How a stored failed turn is flagged for its card. */
export function failureFlags(message: string): Pick<WidgetChatMessage, 'aiUnavailable' | 'needCredits' | 'errorDetail'> {
  if (/insufficient_credits/i.test(message)) return { needCredits: true }
  if (PROVIDER_TROUBLE.test(message)) return { aiUnavailable: true }
  const detail = buildFailureDetail(message)
  return detail ? { errorDetail: detail } : {}
}

/**
 * Record a build that gave up as a FAILED TURN in the widget's chat: everything its last
 * checkpoint holds — the timeline (prose, reasoning, every tool row and agent log), the
 * summarized reasoning, the spend, how long it ran — plus the error, flagged retryable and
 * resumable. Never a second answer for the same turn (a settled reply, or the card a watching
 * tab wrote itself, wins). Resolves whether it wrote.
 */
export async function persistBuildFailure(
  db: Db,
  args: {
    userId: string
    widgetId: string
    turnId: string | null
    userText: string
    checkpoint: BuildCheckpoint | null
    message: string
  }
): Promise<boolean> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  // A deleted widget is not resurrected by its failed build.
  if (existing === null) return false
  const chat = existing?.chat ?? []
  if (args.turnId && chat.some((m) => m.turnId === args.turnId && m.role === 'assistant')) return false

  const cp = args.checkpoint
  // The real reason: a "kept failing" verdict is about attempts; the checkpoint says what failed.
  const reason = cp?.failure?.message && /kept failing/i.test(args.message) ? cp.failure.message : args.message
  const events: WidgetTurnEvent[] = [...(cp?.events ?? [])]
  if (!events.some((e) => e.type === 'error')) events.push({ id: newId(), type: 'error', message: reason.slice(0, 500) })

  const writes: { collection: string, doc_id: string, data: Json }[] = []
  let seq = chat.length
  const chatDoc = (message: WidgetChatMessage) => {
    writes.push({
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: { widgetId: args.widgetId, seq: seq++, message } as unknown as Json
    })
  }
  const now = Date.now()
  const author = { id: args.userId }
  const hasUserTurn = args.turnId
    ? chat.some((m) => m.turnId === args.turnId && m.role === 'user')
    : chat.at(-1)?.role === 'user' && chat.at(-1)?.content === args.userText
  if (args.userText && !hasUserTurn) {
    chatDoc({ id: newId(), role: 'user', content: args.userText, at: cp?.startedAt ?? now, author, ...(args.turnId ? { turnId: args.turnId } : {}) })
  }
  const usage = cp?.usage && totalTokens(cp.usage) > 0 ? cp.usage : undefined
  chatDoc({
    id: newId(),
    role: 'assistant',
    content: '',
    at: now,
    author,
    error: true,
    retryable: true,
    resumable: true,
    ...failureFlags(reason),
    events: capTurnEvents(events),
    ...(cp?.thinking?.trim() ? { thinking: cp.thinking } : {}),
    ...(usage ? { usage } : {}),
    ...(cp ? { durationMs: Math.max(0, now - cp.startedAt) } : {}),
    ...(args.turnId ? { turnId: args.turnId } : {})
  })
  // What it spent is real spend, failed or not: Account → Usage shows it like any build.
  if (usage) {
    const usageId = newId()
    writes.push({
      collection: 'usage',
      doc_id: usageId,
      data: {
        id: usageId,
        time: now,
        kind: 'widget',
        mode: 'platform',
        model: '',
        label: (args.userText || '(failed build)').slice(0, 200),
        widgetId: args.widgetId,
        usage
      } as unknown as Json
    })
  }

  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: args.userId,
      collection: w.collection,
      doc_id: w.doc_id,
      data: pgSafe(w.data),
      deleted: false,
      origin: 'server:widget-build'
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`failed-turn write failed: ${error.message}`)
  return true
}

/**
 * A durable build gave up for good: mark the row failed and record the failed turn in the
 * chat from the checkpoint the row keeps (see persistBuildFailure). The row is RETAINED with
 * that checkpoint (see the sweep's retention) so Retry can continue it. Never throws.
 */
export async function failBuildJob(
  db: Db,
  job: { id: string; user_id: string; widget_id: string; turn_id?: string | null; payload?: unknown },
  message: string
): Promise<void> {
  await markJobError(db, job.id, message)
  try {
    // The row as it stands now: the failing slice saved its checkpoint after this caller
    // read the row.
    const { data } = await db.from('widget_build_jobs').select('payload, turn_id').eq('id', job.id).maybeSingle()
    const payload = ((data as { payload?: unknown } | null)?.payload ?? job.payload ?? {}) as WidgetBuildPayload
    await persistBuildFailure(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      turnId: (data as { turn_id?: string | null } | null)?.turn_id ?? job.turn_id ?? payload.turnId ?? null,
      userText: (payload.userText ?? '').trim(),
      checkpoint: isBuildCheckpoint(payload.resume) ? payload.resume : null,
      message
    })
  } catch (err) {
    console.error('[widget-build] the failed turn could not be recorded in the chat', job.id, err)
  }
}

export type ResumeBuildOutcome =
  /** Parked for a retry from its checkpoint: claim it (/jobs/:id/continue) or let the sweep. */
  | { status: 'resumed'; jobId: string; events: WidgetTurnEvent[]; createdAt: number }
  /** Still queued or running somewhere: follow it. */
  | { status: 'active'; jobId: string; events: WidgetTurnEvent[]; createdAt: number }
  /** Nothing to continue: no such turn (or its row is gone), a BYOK turn, or a finished one. */
  | { status: 'missing' | 'byok' | 'done' }

/**
 * Retry a FAILED or STOPPED turn by CONTINUING it: the job row is parked for a retry with its
 * checkpoint — the conversation so far, every file written, the timeline — and a note telling
 * the model to carry on rather than start over. The failed turn's card leaves the chat (its
 * rows, error included, live on in the resumed turn's timeline, which continues from them).
 */
export async function resumeBuildJob(db: Db, userId: string, turnId: string): Promise<ResumeBuildOutcome> {
  const { data: row, error } = await db
    .from('widget_build_jobs')
    .select('*')
    .eq('user_id', userId)
    .eq('turn_id', turnId)
    .maybeSingle()
  if (error) throw new Error(`build read failed: ${error.message}`)
  if (!row) return { status: 'missing' }
  if (row.byok) return { status: 'byok' }
  if (row.status === 'done') return { status: 'done' }
  const payload = (row.payload ?? {}) as unknown as WidgetBuildPayload
  if (!Array.isArray(payload.messages) || !payload.messages.length) return { status: 'missing' }
  const cp = isBuildCheckpoint(payload.resume) ? payload.resume : null
  const createdAt = Date.parse(row.created_at) || Date.now()
  const events = cp?.events ?? []
  if (row.status === 'queued' || row.status === 'running') return { status: 'active', jobId: row.id, events, createdAt }

  // error / cancelled → a retry that continues. The note rides on the checkpoint's loop (a turn
  // with no completed round gets a fresh one, so the model still hears about its files).
  const why = row.status === 'cancelled' ? 'it was stopped' : buildFailureDetail(row.error ?? cp?.failure?.message ?? '')
  const note = resumeNoteFor('retry', cp?.files ?? null, 0, why)
  const resume: BuildCheckpoint | undefined = cp
    ? {
        ...cp,
        loop: cp.loop ? { ...cp.loop, note } : freshLoopCheckpoint(CHAT_MAX_ROUNDS, cp.probedUrls ?? [], note, parseTeamMode(payload.team)),
        // A fresh start on escalation, and the retry marker for the timeline.
        idle: 0,
        cuts: 0,
        failure: { message: (row.error ?? cp.failure?.message ?? 'stopped').slice(0, 500), at: Date.now() }
      }
    : undefined
  const { data: parked, error: parkError } = await db
    .from('widget_build_jobs')
    .update({
      status: 'running',
      phase: 'retrying',
      attempts: 0,
      error: null,
      cancelled_at: null,
      lease_until: new Date(Date.now() + PARKED_LEASE_MS).toISOString(),
      payload: pgSafe(resume ? { ...payload, resume } : payload) as unknown as Json
    })
    .eq('id', row.id)
    .in('status', ['error', 'cancelled'])
    .select('id')
  if (parkError) throw new Error(`build resume failed: ${parkError.message}`)
  // Someone else moved it meanwhile (another device's Retry): follow whatever it is now.
  if (!parked?.length) return { status: 'active', jobId: row.id, events, createdAt }

  await dropFailedTurnCards(db, userId, row.widget_id, turnId)
  return { status: 'resumed', jobId: row.id, events, createdAt }
}

/** Tombstone the failed / stopped assistant cards of `turnId` — the resumed turn replaces
 *  them, and its timeline carries their rows. A settled reply is never touched. Best effort. */
async function dropFailedTurnCards(db: Db, userId: string, widgetId: string, turnId: string): Promise<void> {
  try {
    const rec = await readWidgetDoc(db, userId, widgetId)
    const stale = (rec?.chat ?? []).filter((m) => m.role === 'assistant' && m.turnId === turnId && (m.retryable || m.error || m.stopped))
    if (!stale.length) return
    const { error } = await db.from('user_docs').upsert(
      stale.map((m) => ({
        user_id: userId,
        collection: 'widget-chat',
        doc_id: `${widgetId}${WIDGET_CHILD_SEP}${m.id}`,
        data: null,
        deleted: true,
        origin: 'server:widget-build'
      })),
      { onConflict: 'user_id,collection,doc_id' }
    )
    if (error) console.warn('[widget-build] could not drop the failed turn card', widgetId, error.message)
  } catch (err) {
    console.warn('[widget-build] could not drop the failed turn card', widgetId, err)
  }
}
