// Durable background widget builds — the server half of the widget creator chat.
//
// Every platform-mode chat build turn is recorded as a widget_build_jobs row before
// the response streams (see api/widgets/generate.post.ts). When the browser stays
// connected, the client commits the result exactly as before and the job just flips
// to 'done'. When the browser DISCONNECTS mid-run (tab closed, laptop shut), the
// route requeues the job instead of losing the work, and the widgets:build sweep
// (server/tasks/widgets/build.ts) re-runs the full agentic turn here — detached from
// any client — then persists the outcome straight into the user's replicated
// user_docs widget record. The replicator on each signed-in device picks the row up
// and the built widget simply appears, chat transcript included.
//
// The runner deliberately mirrors the CLIENT turn pipeline (useWidgetAI.chat →
// useWidgetChat.send → useWidgetVersions.commitGeneratedCode → setWidgetChat): same
// tool loop, same sanitizer, same options parsing, same version/chat shapes, same
// pruning caps — so a record written here is indistinguishable from one written by
// a connected client.

import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { WidgetChatAction, WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { WIDGET_CHAT_SYSTEM, buildVerifierLint, parseAssistantOptions } from '../../app/codegen/widgetPrompt'
import { runWidgetToolLoop, SUBAGENT_ROUND_BUDGET, WIDGET_CHAT_TOOLS, WEB_SEARCH_TOOL, type ChatTurn } from '../../app/codegen/widgetToolLoop'
import { createTurnRecorder, type ToolCallContext, type ToolExecution, type WidgetTurnEvent } from '../../app/codegen/turnEvents'
import { createProgressPump, type WidgetBuildProgress } from './widgetBuildProgress'
import { sanitizeCode, sanitizeTree } from '../../app/codegen/sanitize'
import {
  formatProbeFailure,
  formatProbeResult,
  probeRequestFrom,
  unprobedHttpUrls,
  unprobedTreeWarning,
  writeWidgetToolResult
} from '../../app/codegen/probe'
import { openHttpFetch } from './openHttp'
import { changeMeta, createRepoDraft, isRepoTool } from '../../app/codegen/repoDraft'
import { ENTRY_PATH, commitFields, entryCode, scannableCode, versionFiles, type WidgetFile } from '../../app/widgets/files'
import {
  CODEGEN_MAX_TOKENS,
  DEFAULT_CODEGEN_MODEL,
  buildJobReasoning,
  codegenMinOutputTokens,
  isCodegenModel,
  turnModel
} from '../../app/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '../../app/codegen/usage'
import { newId } from '../../app/widgets/db/prune'
import { WIDGET_CHILD_SEP } from '../../app/sync/docTypes'
import { loadServerDoc } from './connectionDocs'
import { loadServerPublicApiDirectory } from './publicApiDirectory'
import { formatApiSearchResults, searchPublicApis } from '../../app/codegen/publicApiSearch'
import { openCreditGateForUser, estimateTokens, type CreditGate } from './billing/credits'
import { WIDGET_BUILD_TIMEOUT_MS, chatInputChars } from './requestGuards'
import { headHasTitle, nameUnnamedWidget } from './widgetAutoTitle'
import { BROWSER_TOOL_TIMEOUT_RESULT } from '~/codegen/replTool'

type Db = SupabaseClient<Database>
type JobRow = Database['public']['Tables']['widget_build_jobs']['Row']

/** The full chat request, stored on the job so a detached re-run needs nothing from
 *  the client. Mirrors the generate route's chat-mode body. */
export interface WidgetBuildPayload {
  /** The conversation as sent; the current turn carries content blocks when the
   *  user attached files, so a detached re-run still sees the same screenshot. */
  messages: ChatTurn[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  fast?: boolean
  deep?: boolean
  webSearch?: boolean
  model?: string
  /** 'fast' for a Turbo turn — re-run on the same fast model and billed the same way. */
  speed?: 'fast'
  /** Ledger label (the raw user message, capped). */
  label?: string
  /** The raw user message of this turn, uncapped — becomes the version prompt and
   *  (if the client's send-time persist never flushed) the user chat turn. */
  userText?: string
  /** The turn's idempotency key, carried so a detached re-run stamps the same value and
   *  a second rescue recognizes the turn as already persisted. */
  turnId?: string | null
  /** Plan mode: the re-run refuses the write tools too. */
  plan?: boolean
  /** The turn came from the mobile app (it sent `turn`): it thinks at APP_BUILD_EFFORT,
   *  and a timeout gets a lighter run (retryLighterOrFail). Web turns never set it. */
  app?: boolean
  /** Set by retryLighterOrFail: this re-run follows a turn that ran out of wall clock,
   *  and runs without thinking (LIGHT_BUILD_EFFORT where thinking cannot be switched
   *  off — see buildJobReasoning) so it fits where the first one did not. */
  lite?: boolean
  /** Files the user @-mentioned (already inlined in `messages`; kept for the record). */
  mentionedFiles?: string[]
}

const MAX_DOC_CHARS = 16000

// The route holds the job lease for the attached run; the sweep re-leases per
// attempt. Must comfortably exceed WIDGET_BUILD_TIMEOUT_MS so a live run is never
// double-claimed, while an evicted worker's job is rescued within ~1 minute after
// its timeout would have fired anyway.
export const BUILD_LEASE_MS = WIDGET_BUILD_TIMEOUT_MS + 60_000

/** What a build that ran out of its own wall-clock budget tells the user. One
 *  constant because the route and the sweep both reach this outcome and a build
 *  should not describe itself two different ways depending on which one got there. */
export const BUILD_TIMEOUT_MESSAGE =
  'this build did not finish inside the time limit — try asking for a smaller change'

/** What a build that ran out of OUTPUT budget tells the user. Separate from the
 *  timeout message because the remedy differs: the timeout may clear on a retry of a
 *  smaller request, whereas this one produced a module too long to finish writing —
 *  the answer is a smaller change or a bigger balance, never the same request again. */
export const BUILD_TRUNCATED_MESSAGE =
  'this build ran past the model\'s output limit and the half-written code was discarded — ask for a smaller change'

/**
 * The build hit WIDGET_BUILD_TIMEOUT_MS rather than failing.
 *
 * Typed because the two are worth opposite reactions and were indistinguishable: a
 * transient upstream error is worth another attempt, while a turn that does not FIT
 * in the budget will not fit on the retry either. The sweep read every failure as the
 * first kind, so a too-big build was re-run until MAX_ATTEMPTS — four full model runs,
 * ten minutes, four times the spend, to reach the answer the first one already had.
 */
export class BuildTimeoutError extends Error {
  constructor() {
    super(BUILD_TIMEOUT_MESSAGE)
    this.name = 'BuildTimeoutError'
  }
}

/** Insert the job row for a starting chat build turn ('running', route-held lease). */
export async function createBuildJob(
  db: Db,
  input: {
    userId: string
    widgetId: string
    payload: WidgetBuildPayload
    turnId?: string | null
    /** Set when the turn was sent on someone else's live shared screen: the job
     *  belongs to the sender (their widget, their thread) but is billed to the
     *  session owner. Without it a rescued build would bill the guest — who may
     *  have no credits at all — and die at the gate instead of finishing. */
    payerId?: string | null
    collabSessionId?: string | null
  }
): Promise<string | null> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .insert({
      user_id: input.userId,
      widget_id: input.widgetId,
      status: 'running',
      payload: input.payload as unknown as Json,
      // The turn's idempotency key: lets the client cancel BY TURN (it does not know the
      // job id) and lets the persist path recognize a turn it already recorded.
      turn_id: input.turnId ?? null,
      payer_id: input.payerId ?? null,
      collab_session_id: input.collabSessionId ?? null,
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .select('id')
    .single()
  if (error) {
    // Job bookkeeping is durability, not correctness: a jobs-table outage must not
    // block a generation the user is watching. Log loudly and degrade.
    console.error('[widget-build] job insert failed', error)
    return null
  }
  return data?.id ?? null
}

export async function markJobDone(db: Db, jobId: string, versionId?: string | null): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'done', phase: 'done', error: null, lease_until: null, version_id: versionId ?? null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark done failed', jobId, error)
}

export async function markJobError(db: Db, jobId: string, message: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'error', phase: 'error', error: message.slice(0, 500), lease_until: null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark error failed', jobId, error)
}

/**
 * Client went away mid-run: hand the job to the sweep for a detached re-run.
 *
 * A stream cancel cannot distinguish an intentional Stop from a dead connection, so this
 * must NOT requeue a turn the user cancelled — doing so re-ran the build, re-charged the
 * credit gate, and resurrected a turn the client had already retracted from the thread.
 * The client marks the turn 'cancelled' (cancel_widget_build) before aborting; the status
 * filter below is what makes that stick, because 'cancelled' is terminal.
 */
export async function requeueJob(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'queued', lease_until: null })
    .eq('id', jobId)
    // Never requeue a job that already settled (done/error/cancelled raced the disconnect).
    .eq('status', 'running')
    .is('cancelled_at', null)
  if (error) console.error('[widget-build] requeue failed', jobId, error)
}

/**
 * An APP turn hit OUR OWN timeout: run it once more, thinking less — or, if that was already
 * the lighter run, fail it with a reason.
 *
 * Re-running the same request was pointless and used to happen up to MAX_ATTEMPTS times:
 * each attempt opened a fresh credit gate and spent a full turn's tokens, and nothing from
 * the timed-out attempt was reused, so a turn that did not fit cost up to 4x and took
 * minutes to reach a terminal error. What does not fit, though, is almost always the
 * REASONING, not the code: a new widget is a few thousand tokens of module after many
 * more of thinking. So the one retry differs where it matters — no thinking where the
 * model allows it, LIGHT_BUILD_EFFORT otherwise (buildJobReasoning) — and gets its own clock.
 *
 * Keyed on the payload's `lite` flag, not on `attempts`: a turn the sweep rescued from a
 * dropped connection (the phone locked) has already spent an attempt without ever having
 * timed out, and still deserves its lighter retry. The sweep's MAX_ATTEMPTS still bounds
 * the total.
 *
 * Resolves true when the lighter run was queued — the turn is still under way.
 */
export async function retryLighterOrFail(db: Db, jobId: string, payload?: unknown): Promise<boolean> {
  let current = payload
  if (current === undefined) {
    const { data, error } = await db
      .from('widget_build_jobs')
      .select('payload')
      .eq('id', jobId)
      .maybeSingle()
    if (error) return false
    current = data?.payload
  }
  const body = (current && typeof current === 'object' ? current : {}) as WidgetBuildPayload
  if (body.lite === true) {
    await markJobError(db, jobId, BUILD_TIMEOUT_MESSAGE)
    return false
  }
  const { data, error } = await db
    .from('widget_build_jobs')
    .update({ status: 'queued', lease_until: null, payload: { ...body, lite: true } as unknown as Json })
    .eq('id', jobId)
    // As requeueJob: never revive a turn that settled or was cancelled meanwhile.
    .eq('status', 'running')
    .is('cancelled_at', null)
    .select('id')
  if (error) console.error('[widget-build] lighter requeue failed', jobId, error)
  return !error && !!data?.length
}

/**
 * Requeue a turn that hit OUR OWN timeout — at most once, then fail it with a reason.
 *
 * A timeout was previously classified as transient and identical to a dead connection, so the
 * sweep re-ran the whole turn up to MAX_ATTEMPTS times. Each attempt opened a fresh credit gate
 * and spent a full turn's tokens, and nothing from the timed-out attempt was reused (no partial
 * text, no captured code) — so a prompt that simply does not fit in WIDGET_BUILD_TIMEOUT_MS cost up
 * to 4x and took minutes to reach a terminal error. Re-running it was never going to make it fit.
 *
 * One retry is still worth having: a genuinely stalled upstream (a slow provider, a hung
 * connection) often succeeds on a second try. Beyond that the honest answer is to stop and say
 * so, which is also actionable — "ask for a smaller change" is advice the user can act on,
 * whereas "build kept failing" after four charges is not.
 */
export async function requeueTimeoutOnce(db: Db, jobId: string): Promise<void> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .select('attempts')
    .eq('id', jobId)
    .maybeSingle()
  if (error) return
  if ((data?.attempts ?? 0) >= 1) {
    await markJobError(db, jobId, BUILD_TIMEOUT_MESSAGE)
    return
  }
  await requeueJob(db, jobId)
}

/** Mark a turn cancelled from server code (the route's own cancel path can also reach
 *  this when it already knows the client asked to stop). Terminal — the sweep skips it. */
export async function markJobCancelled(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null })
    .eq('id', jobId)
    .in('status', ['queued', 'running'])
  if (error) console.error('[widget-build] mark cancelled failed', jobId, error)
}

/** Has this job been cancelled while we were streaming? Read right before a requeue, so a
 *  Stop that arrives during the run still wins the race against the disconnect handler. */
export async function jobWasCancelled(db: Db, jobId: string): Promise<boolean> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .select('status, cancelled_at')
    .eq('id', jobId)
    .maybeSingle()
  if (error) return false
  return data?.status === 'cancelled' || !!data?.cancelled_at
}

/** Best-effort live transcript checkpoint for cross-device / detached progress. Never throws. */
export async function pushProgress(db: Db, jobId: string, progress: WidgetBuildProgress): Promise<void> {
  try {
    const { error } = await db
      .from('widget_build_jobs')
      .update({ progress: progress as unknown as Json })
      .eq('id', jobId)
    if (error) console.warn('[widget-build] progress update failed', jobId, error.message)
  } catch (err) {
    console.warn('[widget-build] progress update failed', jobId, err)
  }
}

/** Best-effort live phase for cross-device progress (fire-and-forget). */
function pushPhase(db: Db, jobId: string, phase: string): void {
  void db
    .from('widget_build_jobs')
    .update({ phase })
    .eq('id', jobId)
    .then(({ error }) => {
      if (error) console.warn('[widget-build] phase update failed', jobId, error.message)
    })
}

/**
 * Read the user's replicated widget record, ASSEMBLED from the three collections a
 * widget is stored as: the 'widget' head, one 'widget-version' doc per version and one
 * 'widget-chat' doc per message (see WIDGET_CHILD_SEP in app/sync/docTypes).
 *
 * Returns undefined when absent, null when TOMBSTONED (widget was deleted).
 *
 * Pre-split heads still carry `versions`/`chat` inline; those are used as a fallback,
 * exactly as the client's assembleRecord does, so this server keeps working against
 * accounts that have not been touched since the split.
 */
export async function readWidgetDoc(db: Db, userId: string, widgetId: string): Promise<WidgetRecord | undefined | null> {
  const childPrefix = `${widgetId}${WIDGET_CHILD_SEP}`
  const [head, children] = await Promise.all([
    db
      .from('user_docs')
      .select('data, deleted')
      .eq('user_id', userId)
      .eq('collection', 'widget')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    db
      .from('user_docs')
      .select('collection, doc_id, data, deleted')
      .eq('user_id', userId)
      .in('collection', ['widget-version', 'widget-chat'])
      .like('doc_id', `${childPrefix}%`)
  ])
  if (head.error) throw new Error(`widget doc read failed: ${head.error.message}`)
  if (children.error) throw new Error(`widget child docs read failed: ${children.error.message}`)
  if (head.data?.deleted) return null

  const inline = (head.data?.data ?? undefined) as WidgetRecord | undefined
  const versions: WidgetVersion[] = []
  const chat: { seq: number, message: WidgetChatMessage }[] = []
  for (const row of children.data ?? []) {
    if (row.deleted) continue
    if (row.collection === 'widget-version') {
      const v = (row.data as { version?: WidgetVersion } | null)?.version
      if (v) versions.push(v)
    } else {
      const d = row.data as { seq?: number, message?: WidgetChatMessage } | null
      if (d?.message) chat.push({ seq: Number(d.seq ?? 0), message: d.message })
    }
  }
  if (!head.data && !versions.length && !chat.length) return undefined

  versions.sort((a, b) => a.createdAt - b.createdAt)
  chat.sort((a, b) => a.seq - b.seq)
  const mergedChat = chat.length ? chat.map((c) => c.message) : (inline?.chat ?? [])
  return {
    ...(inline ?? { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: versions.length ? versions : (inline?.versions ?? []),
    activeVersionId: inline?.activeVersionId ?? null,
    ...(mergedChat.length ? { chat: mergedChat } : {})
  }
}

/** How many chat messages the widget already has, so appended messages get the next
 *  `seq` values (thread order is carried explicitly — message ids are uuids). */
function nextChatSeq(record: WidgetRecord): number {
  return (record.chat ?? []).length
}

/**
 * Persist a detached build outcome into the replicated widget record: append the
 * version (when the turn built one), ensure the user turn exists (the client's
 * send-time persist usually flushed it, but a fast close can outrun the outbox),
 * and append the settled assistant message. Written with a server origin so every
 * device's replicator treats it as a foreign change and pulls it.
 */
export async function persistBuildResult(
  db: Db,
  args: {
    userId: string
    widgetId: string
    userText: string
    text: string
    code: string | null
    files?: WidgetFile[] | null
    thinking: string
    actions: WidgetChatAction[]
    /** The turn's timeline, as the transcript renders it (see ~/codegen/turnEvents). */
    events?: WidgetTurnEvent[]
    usage: TokenUsage | null
    durationMs: number
    /** Model that produced this turn, for the usage event. */
    model?: string
    /** The turn's idempotency key. When the stored thread already contains a message
     *  stamped with it, this turn was already persisted and nothing is appended. */
    turnId?: string | null
  }
): Promise<{ versionId: string | null, needsTitle?: boolean }> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  if (existing === null) throw new Error('widget was deleted')
  const record: WidgetRecord = existing
    ? structuredClone(existing)
    : { widgetId: args.widgetId, versions: [], activeVersionId: null }

  // IDEMPOTENCY. A rescue of a run that actually SUCCEEDED used to append a second
  // identical version and a second assistant reply, and charge again: the attached run
  // could complete while markJobDone failed (its error was only logged) or while cancel()
  // never fired (silent TCP death, device sleep), leaving the row 'running' until its
  // lease expired and the sweep re-ran the whole turn. De-duping "only the user turn" was
  // not enough, because the give-away is the ASSISTANT side. The turn id makes it explicit.
  //
  // `!m.retryable` matters: the client stamps a failed/interrupted turn's own stub
  // assistant message with the SAME turnId and `retryable: true` before it can know a
  // detached rescue is still in flight (see useWidgetChat.ts's send() catch racing
  // useWidgetBuildJobs' async mirror refresh). Treating that stub as "already persisted"
  // silently discarded the real, successful rescue result underneath it — the job still
  // flipped to 'done', but nothing durable ever got the real answer. No genuinely-settled
  // turn (ask-only or built, with or without lint warnings) ever sets `retryable`, so this
  // stays a clean discriminator between "really done" and "a client gave up on this turn."
  if (args.turnId) {
    const already = (record.chat ?? []).some(
      (m) => m.turnId === args.turnId && m.role === 'assistant' && !m.retryable
    )
    if (already) {
      const built = (record.chat ?? []).find((m) => m.turnId === args.turnId && m.versionId)
      return { versionId: built?.versionId ?? null }
    }
  }

  const writes: { collection: string, doc_id: string, data: Json }[] = []

  // Version append — ONE new 'widget-version' doc; no other version is rewritten, so a
  // concurrent append from a device cannot be clobbered by this one (or vice versa).
  let version: WidgetVersion | null = null
  if (args.code) {
    version = {
      id: newId(),
      prompt: args.userText || '(chat edit)',
      // Same helper the three client drivers use, so a version written by a rescued
      // background build is indistinguishable from one a connected client wrote.
      ...commitFields({ code: args.code, files: args.files ?? undefined }),
      createdAt: Date.now(),
      parentId: record.activeVersionId ?? undefined,
      usage: args.usage ?? undefined
    }
    record.activeVersionId = version.id
    writes.push({
      collection: 'widget-version',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${version.id}`,
      data: { widgetId: args.widgetId, version } as unknown as Json
    })
  }

  // Thread append — mirrors useWidgetChat.send's settled patch + persist, as per-message
  // docs so two writers append instead of overwriting.
  let seq = nextChatSeq(record)
  const chatDoc = (message: WidgetChatMessage) => {
    writes.push({
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: { widgetId: args.widgetId, seq: seq++, message } as unknown as Json
    })
  }

  // Was "is the LAST message this user turn" — safe only while a rescue only ever ran
  // against a thread still ending on the user turn. Now that the idempotency check above
  // can see past a poisoned retryable stub, that stub (an assistant message) can be the
  // last one, so the old check would re-append a duplicate user turn underneath it. Scan
  // by turnId instead wherever we have one; keep the old positional check as the fallback
  // for the (theoretical) turnId-less caller.
  const hasUserTurn = args.turnId
    ? (record.chat ?? []).some((m) => m.turnId === args.turnId && m.role === 'user')
    : (() => {
        const last = (record.chat ?? [])[(record.chat ?? []).length - 1]
        return !!last && last.role === 'user' && last.content === args.userText
      })()
  // Dated and attributed like a turn the client would have written (the rescue used to
  // leave both out, so a background-built turn read as undated and anonymous).
  const now = Date.now()
  const author = { id: args.userId }
  if (args.userText && !hasUserTurn) {
    chatDoc({ id: newId(), role: 'user', content: args.userText, at: now, author, ...(args.turnId ? { turnId: args.turnId } : {}) })
  }
  const { content, options } = parseAssistantOptions(args.text)
  chatDoc({
    id: newId(),
    role: 'assistant',
    content: content || args.text,
    at: now,
    author,
    options: options.length ? options : undefined,
    actions: args.actions.length ? args.actions : undefined,
    events: args.events?.length ? args.events : undefined,
    thinking: args.thinking.trim() || undefined,
    usage: args.usage && totalTokens(args.usage) > 0 ? args.usage : undefined,
    durationMs: args.durationMs,
    ...(args.turnId ? { turnId: args.turnId } : {}),
    ...(version
      ? { builtVersion: true, versionId: version.id, builtAt: version.createdAt }
      : {})
  })

  // The head carries only the active pointer (+ whatever it already had). Spread the
  // existing head so nothing it holds — meta, provenance — is dropped, and strip the
  // legacy inline arrays now that the content lives in child docs.
  const head: WidgetRecord = { ...record, versions: [], activeVersionId: record.activeVersionId }
  delete (head as { chat?: unknown }).chat
  writes.push({ collection: 'widget', doc_id: args.widgetId, data: head as unknown as Json })

  // Record the SPEND as a replicated usage event, exactly as the client path does via
  // recordUsage. Detached builds wrote nothing here, so every background/rescued build was
  // missing from Account → Usage and from the per-version token display: the credit ledger
  // knew about the charge but the user's own spend history did not, and the two disagreed
  // for precisely the builds the user never watched happen.
  if (args.usage && totalTokens(args.usage) > 0) {
    const usageId = newId()
    writes.push({
      collection: 'usage',
      doc_id: usageId,
      data: {
        id: usageId,
        time: Date.now(),
        kind: 'widget',
        // A detached run always goes through the platform proxy — a BYOK turn cannot be
        // re-run server-side (the key never leaves the user's browser).
        mode: 'platform',
        model: args.model ?? '',
        label: (args.userText || '(background build)').slice(0, 200),
        widgetId: args.widgetId,
        ...(version ? { versionId: version.id } : {}),
        usage: args.usage
      } as unknown as Json
    })
  }

  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: args.userId,
      collection: w.collection,
      doc_id: w.doc_id,
      data: w.data,
      deleted: false,
      // A non-tab origin: every device's replicator sees a foreign change and pulls.
      origin: 'server:widget-build'
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`widget doc write failed: ${error.message}`)
  // The widget's FIRST version, on a head nobody has named: the client that would
  // have named it is gone (see widgetAutoTitle.ts), so the caller names it here.
  const needsTitle = !!version && !version.parentId && !headHasTitle(head)
  return { versionId: version?.id ?? null, needsTitle }
}

/**
 * Finish a generation whose LLM call has already resolved: settle the credit gate,
 * reject a genuinely empty turn (nothing to persist), persist the result, and mark
 * the job done.
 *
 * Extracted from runBuildJob's own success/catch tail so the sweep's detached re-run
 * and the route's bounded "finish it here instead of throwing the work away and
 * waiting for the next sweep tick" path (see generate.post.ts's cancel() handler) share
 * ONE implementation — including the turn-id idempotency guarantee in persistBuildResult.
 * `gate.finish` is idempotent (safe to call more than once; only the first call settles
 * anything), so the caller's own catch calling it again after this rethrows is harmless.
 */
export async function finishGenerationResult(
  db: Db,
  gate: CreditGate,
  job: { id: string; user_id: string; widget_id: string; turn_id?: string | null; payer_id?: string | null },
  args: {
    label: string
    userText: string
    model?: string
    turnId?: string | null
    text: string
    code: string | null
    files?: WidgetFile[] | null
    thinking: string
    actions: WidgetChatAction[]
    events?: WidgetTurnEvent[]
    usage: TokenUsage
    outChars: number
    durationMs: number
  }
): Promise<{ versionId: string | null }> {
  try {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })

    // NOTHING came back — no prose, no code. Recording that as a finished build writes
    // a blank assistant turn into the durable thread and marks the job done, so every
    // device hydrates an empty bubble that nothing will ever repair: the sweep only
    // rescues jobs that are queued or whose lease expired. Throw instead, so this
    // attempt is retried and, if it keeps coming back empty, ends as a stated failure
    // the user can retry from the chat.
    if (!args.text.trim() && !args.code) {
      throw new Error('the model produced no reply and no widget code')
    }

    const { versionId, needsTitle } = await persistBuildResult(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      // Carry the turn's idempotency key so a SECOND rescue of the same turn recognizes it
      // as already recorded and appends nothing (rather than a duplicate version + reply).
      turnId: job.turn_id ?? args.turnId ?? null,
      model: args.model ?? DEFAULT_CODEGEN_MODEL,
      userText: args.userText,
      text: args.text,
      code: args.code ? sanitizeCode(args.code) : null,
      // The tree, not just the entry: a rescued or detached build that dropped it here
      // stored index.js alone, with its imports pointing at files that never landed.
      files: args.files?.length ? sanitizeTree(args.files) : null,
      thinking: args.thinking,
      actions: args.actions,
      events: args.events,
      usage: totalTokens(args.usage) > 0 ? args.usage : null,
      durationMs: args.durationMs
    })
    await markJobDone(db, job.id, versionId)
    // After the job is done, never before: a name is cosmetic and must not hold the
    // build up. Best effort — nameUnnamedWidget never throws and never overwrites one.
    if (needsTitle) {
      await nameUnnamedWidget(db, {
        userId: job.user_id,
        payerId: job.payer_id,
        widgetId: job.widget_id,
        prompt: args.userText
      })
    }
    return { versionId }
  } catch (err) {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })
    throw err
  }
}

/**
 * Re-run one detached job end-to-end: credit gate → the same chat tool loop the
 * route runs → persist the result into user_docs → job 'done'. Throws on failure;
 * the sweep decides between requeue and terminal error by attempt count.
 */
export async function executeBuildJob(db: Db, job: JobRow): Promise<void> {
  const payload = (job.payload ?? {}) as unknown as WidgetBuildPayload
  const messages = Array.isArray(payload.messages) ? payload.messages : []
  if (!messages.length) throw new Error('job payload has no messages')

  // LEASE HEARTBEAT. The claim takes a BUILD_LEASE_MS lease and nothing ever renewed it, so a
  // run that legitimately outlived its lease became visible to the next sweep as "a running job
  // whose worker died" and could be claimed AGAIN — two workers running the same paid turn. The
  // turn-id idempotency in persistBuildResult stops that duplicating a version, but it does not
  // stop it being charged twice. Renewing while we are demonstrably alive is the actual fix.
  const heartbeat = setInterval(() => {
    void db
      .from('widget_build_jobs')
      .update({ lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString() })
      .eq('id', job.id)
      .eq('status', 'running')
      .then(({ error }) => {
        if (error) console.warn('[widget-build] lease renewal failed', job.id, error.message)
      })
  }, Math.max(15_000, Math.floor(BUILD_LEASE_MS / 3)))

  try {
    return await runBuildJob(db, job, payload, messages)
  } finally {
    clearInterval(heartbeat)
  }
}

/**
 * The version a rescued turn is editing.
 *
 * Read from the stored record rather than reconstructed from the payload: the file tools
 * operate on a real tree, and seeding from an empty one would make the model believe the
 * widget has no files and rebuild it from scratch. Absent/unreadable degrades to an empty
 * tree, which is what a first build legitimately starts from.
 */
async function activeVersionForJob(db: Db, job: JobRow): Promise<WidgetVersion | null> {
  try {
    const rec = await readWidgetDoc(db, job.user_id, job.widget_id)
    if (!rec) return null
    return rec.versions.find((v) => v.id === rec.activeVersionId) ?? rec.versions.at(-1) ?? null
  } catch {
    return null
  }
}

/** The body of a detached run. Split out so executeBuildJob can own the lease heartbeat. */
async function runBuildJob(
  db: Db,
  job: JobRow,
  payload: WidgetBuildPayload,
  messages: ChatTurn[]
): Promise<void> {

  // A deleted widget must not be resurrected by a straggler build.
  const doc = await readWidgetDoc(db, job.user_id, job.widget_id)
  if (doc === null) {
    await markJobError(db, job.id, 'widget deleted')
    return
  }

  const config = useRuntimeConfig() as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Anthropic API key not configured')

  const { model, billingModel, speed } = turnModel(
    payload.model && isCodegenModel(payload.model) ? payload.model : DEFAULT_CODEGEN_MODEL,
    payload.speed
  )
  const inputChars = chatInputChars(messages)
  const label = (payload.label ?? '').trim().slice(0, 200) || 'widget chat'
  const maxRounds = 6 // chat mode (mirror of the route)

  const { thinking: thinkingOn, effort } = buildJobReasoning(payload, model)

  // Bill whoever paid for the live turn, not whoever owns the job row — see
  // createBuildJob's `payerId`.
  const gate = await openCreditGateForUser(job.payer_id ?? job.user_id, {
    model: billingModel,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars + WIDGET_CHAT_SYSTEM.length),
    // +1: the verifier may spend one automatic in-turn repair round; + the subagent
    // budget (mirror of the generate route — the hold must not depend on who runs the turn).
    rounds: maxRounds + 1 + SUBAGENT_ROUND_BUDGET,
    kind: 'widget',
    route: 'task:widgets:build',
    // The same output floor the route enforces. Omitting it here was not a harmless
    // difference — see codegenMinOutputTokens for what a rescued build did without it.
    minOutputTokens: codegenMinOutputTokens(model, thinkingOn)
  })

  const allowed = new Set((payload.docIndex ?? []).flatMap((d) => d.paths ?? []))
  let capturedCode: string | null = null
  let capturedFiles: WidgetFile[] | null = null
  // Seeded from the widget's CURRENT stored tree, so a rescued turn edits the same repo
  // the client was editing rather than starting from an empty one.
  const draft = createRepoDraft(versionFiles(await activeVersionForJob(db, job)))
  // The turn's timeline — the same recorder the browser and the route feed, so a
  // rescued turn carries the transcript a connected tab would have recorded — and the
  // live checkpoint of it, so a device looking at this widget sees the rows arrive.
  const recorder = createTurnRecorder()
  const pump = createProgressPump({ events: () => recorder.events(), push: (p) => pushProgress(db, job.id, p) })

  // Mirrors the generate route: probe bookkeeping so write_widget flags any
  // ctx.data.http() endpoint the code ships unverified (once per turn).
  const probedUrls: string[] = []
  let probeWarned = false
  const executeTool = async (name: string, input: Record<string, unknown>, ctx?: ToolCallContext): Promise<string | ToolExecution> => {
    if (isRepoTool(name)) {
      const before = draft.revision
      const result = draft.apply(name, input, ctx?.agent)
      const execution = (content: string): ToolExecution => ({
        content,
        ok: draft.lastOk,
        ...(draft.lastChange ? { meta: changeMeta(draft.lastChange) } : {})
      })
      if (draft.revision !== before) {
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      // Only a WRITE earns the nudge (see the generate route's executor).
      if (draft.revision === before) return execution(result)
      const unprobedTree = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
      const warn = unprobedTreeWarning(unprobedTree, probeWarned)
      if (!warn) return execution(result)
      probeWarned = true
      return execution(`${result}\n\n${warn}`)
    }
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        // Deprecated alias — and the reason it must keep working: this sweep replays
        // payloads recorded before the file tools existed.
        const before = draft.revision
        const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
        // A refused write (size caps) changes nothing; see the generate route.
        if (draft.revision === before) return refusal
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
      }
      const unprobed = unprobedHttpUrls(code, probedUrls)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    if (name === 'probe_url') {
      // Same fetch path (and SSRF rules) as the runtime ctx.data.http() proxy — see
      // the generate route's executor, which this mirrors for detached re-runs.
      const req = probeRequestFrom(input as Record<string, unknown>)
      probedUrls.push(req.url)
      try {
        const res = await openHttpFetch(req)
        return formatProbeResult(res)
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (name === 'search_public_apis') {
      const query = String((input as { query?: unknown })?.query ?? '')
      const { apis } = await loadServerPublicApiDirectory()
      return formatApiSearchResults(query, searchPublicApis(apis, query))
    }
    // A background run has no tab, hence no console: say so instead of waiting.
    if (name === 'run_js') return BROWSER_TOOL_TIMEOUT_RESULT
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }

  const ac = new AbortController()
  const timeout = setTimeout(() => ac.abort(), WIDGET_BUILD_TIMEOUT_MS)
  let usage = zeroUsage()
  let thinking = ''
  let outChars = 0
  const startedAt = Date.now()

  try {
    const text = await runWidgetToolLoop({
      client: new Anthropic({ apiKey }) as never,
      model,
      speed,
      maxTokens: gate.cappedMaxTokens,
      thinking: thinkingOn,
      effort,
      serverTools: payload.webSearch ? [WEB_SEARCH_TOOL] : undefined,
      system: WIDGET_CHAT_SYSTEM,
      userContent: '',
      history: messages,
      tools: WIDGET_CHAT_TOOLS,
      maxRounds,
      executeTool,
      // The verifier runs on rescued builds too — a detached turn's code deserves
      // the same lint + endpoint probes + one repair round the live route gets.
      // Headless: no stream to carry events — the recorder keeps the timeline for the
      // persisted turn. Plan mode is honoured; delegation is NOT re-armed on a re-run
      // (`agents` unset → run_agent is refused): a turn that timed out with subagents
      // must not spend them all again, bounded exactly like a turn without them.
      plan: payload.plan === true,
      verify: {
        lint: buildVerifierLint(),
        snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null)
      },
      signal: ac.signal,
      onDelta: (delta) => { outChars += delta.length; recorder.text(delta); pump.note(false) },
      onTurnBoundary: () => { recorder.textBoundary(); pump.note(false) },
      onThinking: (delta) => { thinking += delta; recorder.thinking(delta); pump.note(false) },
      onPhase: (p) => pushPhase(db, job.id, p),
      onAgent: (ev) => { recorder.agent(ev); pump.note(true) },
      onTodo: (items) => { recorder.todo(items); pump.note(true) },
      onPlot: (spec) => { recorder.plot(spec); pump.note(true) },
      onToolStart: (e) => { recorder.toolStart(e); pump.note(true) },
      onToolEnd: (e) => { recorder.toolEnd(e); pump.note(true) },
      onSearchStart: ({ toolUseId, query, agent }) => { recorder.searchStart({ id: toolUseId, query, agent }); pump.note(true) },
      onSearchResult: ({ toolUseId, results, error, agent }) => { recorder.searchEnd({ id: toolUseId, results, error, agent }); pump.note(true) },
      onUsage: (u, info) => { usage = addUsage(usage, u); recorder.usage(u, info); pump.note(true) }
    })
    // The last checkpoint — of the settled timeline — before the stored turn replaces
    // it, then no more writes: a late write landing after markJobDone would resurrect
    // a spinner nobody can clear.
    const events = recorder.settle()
    await pump.flush()
    pump.stop()
    await finishGenerationResult(db, gate, job, {
      label,
      userText: (payload.userText ?? '').trim(),
      model: billingModel,
      turnId: payload.turnId,
      text,
      code: capturedCode,
      files: capturedFiles,
      thinking,
      actions: recorder.actions(),
      events,
      usage,
      outChars,
      durationMs: Date.now() - startedAt
    })
  } catch (err) {
    pump.stop()
    await gate.finish({ usage, outChars, label })
    // Nothing else can abort a detached run — there is no client on the other end —
    // so an aborted signal here means the budget ran out, not that anything broke.
    // Say so in the type: the sweep must not spend the rest of the attempt budget
    // re-running a turn that cannot fit.
    if (ac.signal.aborted) throw new BuildTimeoutError()
    throw err
  } finally {
    clearTimeout(timeout)
  }
}
