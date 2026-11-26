// The durable Copilot run engine — the server half of the Copilot chat.
//
// Every platform-mode turn is a `copilot_runs` row (see ~/copilot/copilotRun.ts and
// migration 0150) executed HERE, whether the browser that sent it is still attached
// (the /api/copilot/run route streams the steps back live) or long gone (the
// copilot:run sweep finishes it). One implementation for both, so a turn a phone
// started and a laptop watched end is the same turn:
//
//   claim/lease → credit gate → the SAME runCopilotAgentLoop the browser used, with
//   the server tool executor → checkpoint progress as it goes → write the settled
//   assistant message INTO the replicated conversation doc → row 'done'.
//
// The checkpoint is what makes a run survive its worker. It carries the loop's own
// Anthropic transcript at every round boundary, so a rescue RESUMES from the last
// completed round (tool results included — a widget built in round 2 is not built
// again in the rescue), and it carries the timeline so every other device paints the
// turn while it runs. Only the round in flight when a worker dies is regenerated.
//
// Never throws for a turn-level failure: a model/tool/timeout failure settles into an
// error event the user can read and retry. Only an infrastructure failure propagates
// (a DB write failing), leaving the lease to expire so the sweep retries.

import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { pendingToolUses, runCopilotAgentLoop, type AnthropicLike, type LoopEvent, type MessageParam, type ToolExecutor } from '~/copilot/copilotAgentLoop'
import { COPILOT_SERVER_TOOLS, copilotClientTools, copilotCrewTool, crewLaneClientTools, RUN_AGENTS_TOOL, type CopilotConfirmRequest } from '~/copilot/copilotTools'
import {
  buildCopilotSystemPrompt,
  buildCrewLanePrompt,
  COPILOT_MAX_ROUNDS,
  COPILOT_PHONE_MAX_ROUNDS,
  COPILOT_MAX_TOKENS,
  copilotTuningFor,
  CREW_LANE_MAX_ROUNDS,
  CREW_LANE_MAX_TOKENS,
  CREW_LANE_MIN_TOKENS,
  CREW_MODEL,
  CREW_TUNING,
  DEFAULT_COPILOT_MODEL,
  isCopilotModel,
  withSpokenTurn
} from '~/copilot/copilotContract'
import { compactCrewEvents, createCopilotEventRecorder, crewUsageOf, eventsForResume, settleOpenSteps } from '~/copilot/copilotEvents'
import { runCopilotCrew, type CrewLaneCheckpoint } from '~/copilot/copilotCrew'
import { creditsFor } from '~/codegen/credits'
import {
  readRunProgress,
  type CopilotRunConfirm,
  type CopilotRunErrorCode,
  type CopilotRunFrame,
  type CopilotRunPayload,
  type CopilotRunProgress
} from '~/copilot/copilotRun'
import { assistantText, copilotUid, type CopilotConversation, type CopilotCrewOp, type CopilotEvent, type CopilotMessage } from '~/copilot/copilotTypes'
import { cachedSystem } from '~/codegen/config'
import { addUsage, totalTokens, usageForAnswerDisplay, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { makeCopilotServerExecutor, type CopilotServerExecutorContext } from './copilotServerTools'
import { createBrowserCallBroker } from './copilotBrowserCalls'
import { layoutSnapshot, makeServerAppExecutor, type ServerAppToolContext } from './copilotServerAppTools'
import { createLaneStops } from '~/crew/crewStops'
import { pollLaneStops } from './crewLaneStops'
import { listConnections, readScreen, readUserDoc, resolveActiveScreen, withLayoutClient, writeUserDocs, type ActiveScreenPick } from './copilotUserData'
import { aiErrorFrame } from './aiProviderError'
import { estimateTokens, openCreditGateForUser, type CreditGate } from './billing/credits'
import { pushToUser } from './pushSender'

type Db = SupabaseClient<Database>
export type CopilotRunRow = Database['public']['Tables']['copilot_runs']['Row']

/**
 * Wall clock for ONE ATTEMPT of a run. A turn can chain several widget builds (each
 * up to WIDGET_BUILD_TIMEOUT_MS), so this is generous — and it is not the turn's
 * ceiling: an attempt that runs out of clock after making progress is requeued and
 * RESUMED from its checkpoint by the next sweep, inside a fresh budget. Kept under a
 * Workers cron invocation's own wall limit so the sweep, not the platform, ends it.
 */
export const COPILOT_RUN_TIMEOUT_MS = 12 * 60_000
/** Credit holds of a run outlive its longest attempt (the default 5-min hold would be
 *  released by the reconcile sweep mid-run, and then settle nothing). */
const RUN_HOLD_TTL_SECONDS = Math.ceil(COPILOT_RUN_TIMEOUT_MS / 1000) + 180
/** Claim window; renewed by the heartbeat while the attempt is alive. */
export const COPILOT_RUN_LEASE_MS = 3 * 60_000
/** Delta checkpoints (live text) are coalesced to this cadence; structural events
 *  (tool run/result, round boundaries) checkpoint immediately. */
const CHECKPOINT_MIN_INTERVAL_MS = 1_500
/** How long a trade confirmation waits for a human on ANY device before declining. */
const CONFIRM_TIMEOUT_MS = 3 * 60_000
const CONFIRM_POLL_MS = 1_500
/** Keep-alive cadence to an attached browser; well under its 150s stall guard. */
const PING_INTERVAL_MS = 20_000
/** Progress events are capped so the row stays under the realtime record budget. */
const PROGRESS_MAX_JSON_CHARS = 400_000
const MAX_CONVERSATION_MESSAGES = 400
const MAX_CLOUD_DATA_URL_CHARS = 2048

/** Detach signal reasons: what an external abort of the attempt means. */
export type AbortReason = 'cancel' | 'detach'

export interface RunExecution {
  /** Live frames to the attached browser; undefined for a detached (sweep) run. */
  attached?: (frame: CopilotRunFrame) => void
  /** External abort (the route's client went away, or asked to stop). */
  signal?: AbortSignal
  /** Why `signal` fired. 'detach' requeues for resume; 'cancel' settles as cancelled. */
  abortReason?: () => AbortReason
  /** Ledger route label. */
  route: string
  /** The signed-in user's own client, when the route has their session. The canvas
   *  (workspace_layouts) is read and written through it — see withLayoutClient. */
  layoutDb?: Db
  /** Whether a browser is attached RIGHT NOW. `attached` stays a callable closure after
   *  the stream drops (it just stops sending), so it can't answer this. */
  isAttached?: () => boolean
}

export type CopilotRunOutcome =
  | { status: 'done' }
  | { status: 'error', code: CopilotRunErrorCode }
  | { status: 'cancelled' }
  | { status: 'requeued' }

function anthropicKey(): string {
  const config = useRuntimeConfig() as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Anthropic API key not configured')
  return apiKey
}

function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/** Strip heavy inline data: URLs (the browser's cloud sanitizer rule) in place. */
function stripHeavyDataUrls(node: unknown): void {
  if (!node || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && value.startsWith('data:') && value.length > MAX_CLOUD_DATA_URL_CHARS) {
      ;(node as Record<string, unknown>)[key] = ''
    } else if (value && typeof value === 'object') {
      stripHeavyDataUrls(value)
    }
  }
}

// ───────────────────────────── row lifecycle ─────────────────────────────

/** Insert the row for a starting turn ('running', route-held lease). Returns the
 *  existing row when the same turn was already recorded (a retried POST). */
export async function createCopilotRun(
  db: Db,
  input: { userId: string, conversationId: string, turnId: string, payload: CopilotRunPayload }
): Promise<CopilotRunRow | null> {
  const { data, error } = await db
    .from('copilot_runs')
    .insert({
      user_id: input.userId,
      conversation_id: input.conversationId,
      turn_id: input.turnId,
      status: 'running',
      payload: input.payload as unknown as Json,
      lease_until: new Date(Date.now() + COPILOT_RUN_LEASE_MS).toISOString()
    })
    .select('*')
    .single()
  if (!error && data) return data
  // 23505 = the turn already has a run (a retried POST after a dropped response):
  // hand the caller the existing row rather than forking the turn.
  if (error?.code === '23505') {
    const { data: existing } = await db
      .from('copilot_runs')
      .select('*')
      .eq('user_id', input.userId)
      .eq('turn_id', input.turnId)
      .maybeSingle()
    return existing ?? null
  }
  console.error('[copilot-run] run insert failed', error)
  return null
}

/** Hand the run to the sweep (progress kept — the next attempt resumes). */
export async function requeueCopilotRun(db: Db, runId: string): Promise<void> {
  const { error } = await db
    .from('copilot_runs')
    .update({ status: 'queued', lease_until: null })
    .eq('id', runId)
    .eq('status', 'running')
    .is('cancelled_at', null)
  if (error) console.error('[copilot-run] requeue failed', runId, error)
}

async function markRun(db: Db, runId: string, patch: Database['public']['Tables']['copilot_runs']['Update']): Promise<void> {
  const { error } = await db.from('copilot_runs').update(patch).eq('id', runId)
  if (error) console.error('[copilot-run] update failed', runId, error)
}

/** Has the owner asked to stop this run (cancel route)? Read at round boundaries. */
export async function runWasCancelled(db: Db, runId: string): Promise<boolean> {
  const { data, error } = await db.from('copilot_runs').select('status, cancelled_at').eq('id', runId).maybeSingle()
  if (error) return false
  return data?.status === 'cancelled' || !!data?.cancelled_at
}

// ───────────────────────────── conversation persistence ──────────────────

export interface SettledTurn {
  status: 'done' | 'error'
  events: CopilotEvent[]
  usage: TokenUsage
  durationMs: number
  runId: string
}

/**
 * Write the settled assistant turn into the replicated conversation doc.
 *
 * Read-modify-write of the ONE 'copilot' doc: the user turn is ensured (the browser's
 * send-time persist usually flushed it, but a phone closed instantly can outrun its
 * outbox), the assistant message with this turn id is REPLACED (it exists as a
 * 'running' stub from the send; a rescue of an already-settled turn overwrites it with
 * identical content — idempotent), and the doc's cumulative usage is advanced once.
 * Absent doc → created from the payload. Tombstoned doc (deleted meanwhile) → nothing.
 */
export async function persistCopilotTurn(
  db: Db,
  args: {
    userId: string
    conversationId: string
    turnId: string
    payload: CopilotRunPayload
    turn: SettledTurn
    /** Tokens the turn's crew lanes spent (on CREW_MODEL), recorded as their own usage row. */
    crewUsage?: TokenUsage
  }
): Promise<boolean> {
  const { data: row, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', args.userId)
    .eq('collection', 'copilot')
    .eq('doc_id', args.conversationId)
    .maybeSingle()
  if (error) throw new Error(`conversation read failed: ${error.message}`)
  if (row?.deleted) return false

  const now = Date.now()
  const existing = (row?.data ?? null) as CopilotConversation | null
  const userMessage = plain(args.payload.userMessage)
  stripHeavyDataUrls(userMessage)
  const conv: CopilotConversation = existing
    ? plain(existing)
    : {
        id: args.conversationId,
        title: (args.payload.userText.trim() || 'Untitled chat').slice(0, 60),
        createdAt: now,
        updatedAt: now,
        messages: [],
        reasoningLevel: args.payload.reasoningLevel,
        usage: zeroUsage()
      }
  if (!Array.isArray(conv.messages)) conv.messages = []

  const answer = assistantText({ id: '', role: 'assistant', events: args.turn.events })
  const assistant: CopilotMessage = {
    id: args.turnId,
    role: 'assistant',
    events: plain(compactCrewEvents(args.turn.events)),
    status: args.turn.status,
    createdAt: conv.messages.find((m) => m.id === args.turnId)?.createdAt ?? now,
    durationMs: args.turn.durationMs,
    runId: args.turn.runId,
    ...(usageForAnswerDisplay(totalTokens(args.turn.usage) > 0 ? args.turn.usage : null, answer)
      ? { usage: usageForAnswerDisplay(totalTokens(args.turn.usage) > 0 ? args.turn.usage : null, answer) }
      : {})
  }

  const at = conv.messages.findIndex((m) => m.id === args.turnId)
  const previous = at >= 0 ? conv.messages[at] : undefined
  if (at >= 0) {
    conv.messages[at] = assistant
  } else {
    if (!conv.messages.some((m) => m.id === userMessage.id)) conv.messages.push(userMessage)
    conv.messages.push(assistant)
  }
  // The user turn must sit right before its answer even when the stub existed alone.
  if (!conv.messages.some((m) => m.id === userMessage.id)) {
    const idx = conv.messages.findIndex((m) => m.id === args.turnId)
    conv.messages.splice(Math.max(0, idx), 0, userMessage)
  }
  while (conv.messages.length > MAX_CONVERSATION_MESSAGES) conv.messages.shift()

  // Spend is added once per turn: a rescue that re-persists an already-stamped turn
  // must not count it twice.
  if (totalTokens(args.turn.usage) > 0 && !(previous?.usage && totalTokens(previous.usage) > 0)) {
    conv.usage = addUsage(conv.usage ?? zeroUsage(), args.turn.usage)
  }
  conv.updatedAt = now

  const writes = [{ collection: 'copilot', docId: args.conversationId, data: conv as unknown }]
  if (totalTokens(args.turn.usage) > 0 && !(previous?.usage && totalTokens(previous.usage) > 0)) {
    const usageId = copilotUid()
    writes.push({
      collection: 'usage',
      docId: usageId,
      data: {
        id: usageId,
        time: now,
        kind: 'copilot',
        mode: 'platform',
        model: args.payload.model,
        label: (args.payload.userText || 'Copilot').slice(0, 200),
        usage: args.turn.usage
      }
    })
    if (args.crewUsage && totalTokens(args.crewUsage) > 0) {
      const crewId = copilotUid()
      writes.push({
        collection: 'usage',
        docId: crewId,
        data: {
          id: crewId,
          time: now,
          kind: 'copilot',
          mode: 'platform',
          model: CREW_MODEL,
          label: `${(args.payload.userText || 'Copilot').slice(0, 180)} · crew`,
          usage: args.crewUsage
        }
      })
    }
  }
  await writeUserDocs(db, args.userId, writes)
  return true
}

// ───────────────────────────── the run ───────────────────────────────────

function errorCodeFor(err: unknown, route: string): { code: CopilotRunErrorCode, message?: string, status?: number, balance?: number } {
  const frame = aiErrorFrame(err, route)
  if (frame.code === 'insufficient_credits' || frame.status === 402) return { code: 'insufficient_credits', status: 402, balance: frame.balance }
  if (frame.code === 'ai_provider_rate_limited' || frame.status === 429) return { code: 'ai_rate_limited', status: 429 }
  if (frame.code === 'ai_provider_unavailable' || frame.status === 503) return { code: 'ai_unavailable', status: 503 }
  return { code: 'failed', message: err instanceof Error ? err.message : String(err) }
}

/** Above this, the lanes' resume transcripts are trimmed (tool results first). */
const CREW_CHECKPOINT_MAX_JSON_CHARS = 600_000
const CREW_TRIMMED_RESULT_CHARS = 2_000

/**
 * Keep a crew's checkpoint bounded: eight working lanes each carry their transcript so a
 * resume can continue them. Over the bound, long tool results inside those transcripts
 * are cut (a resumed lane re-reads what it needs); finished lanes carry no transcript.
 */
export function boundCrewCheckpoint<T extends { lanes: Record<string, { transcript?: unknown[] }> }>(crew: T): T {
  if (JSON.stringify(crew).length <= CREW_CHECKPOINT_MAX_JSON_CHARS) return crew
  for (const lane of Object.values(crew.lanes)) {
    for (const msg of lane.transcript ?? []) {
      const content = (msg as { content?: unknown }).content
      if (!Array.isArray(content)) continue
      for (const block of content as Array<Record<string, unknown>>) {
        if (block.type === 'tool_result' && typeof block.content === 'string' && block.content.length > CREW_TRIMMED_RESULT_CHARS) {
          block.content = `${block.content.slice(0, CREW_TRIMMED_RESULT_CHARS)}… (trimmed when the run was checkpointed)`
        }
      }
    }
  }
  return crew
}

/** The timeline a settled failure leaves: open steps closed + one error line. */
function failedEvents(events: CopilotEvent[], code: CopilotRunErrorCode, message?: string): CopilotEvent[] {
  return [...settleOpenSteps(events), { id: copilotUid(), type: 'error', code, message: message ?? code }]
}

/**
 * Run one claimed row end-to-end. Holds a lease heartbeat for the duration (a run
 * that legitimately outlives COPILOT_RUN_LEASE_MS must not be re-claimed and charged
 * twice). Throws only on infrastructure failures — see the module header.
 */
export async function executeCopilotRun(db: Db, run: CopilotRunRow, exec: RunExecution): Promise<CopilotRunOutcome> {
  const heartbeat = setInterval(() => {
    void db
      .from('copilot_runs')
      .update({ lease_until: new Date(Date.now() + COPILOT_RUN_LEASE_MS).toISOString() })
      .eq('id', run.id)
      .eq('status', 'running')
      .then(({ error }) => {
        if (error) console.warn('[copilot-run] lease renewal failed', run.id, error.message)
      })
  }, Math.max(15_000, Math.floor(COPILOT_RUN_LEASE_MS / 4)))
  // A widget build inside a tool call is minutes of silence on the wire; the
  // attached browser must not mistake it for a dead connection.
  const ping = exec.attached ? setInterval(() => exec.attached?.({ type: 'ping' }), PING_INTERVAL_MS) : null
  try {
    return await runAttempt(db, run, exec)
  } finally {
    clearInterval(heartbeat)
    if (ping) clearInterval(ping)
  }
}

async function runAttempt(db: Db, run: CopilotRunRow, exec: RunExecution): Promise<CopilotRunOutcome> {
  const userId = run.user_id
  const payload = run.payload as unknown as CopilotRunPayload
  const model = isCopilotModel(payload.model) ? payload.model : DEFAULT_COPILOT_MODEL
  const startedAt = Date.now()
  const label = (payload.userText || 'Copilot').slice(0, 200)

  // ── Resume state ───────────────────────────────────────────────────────
  const prior = readRunProgress(run.progress)
  const resume = prior?.transcript?.length ? prior : null
  // A crew that was running when the last attempt died: its round is re-executed (the
  // transcript ends on the pending run_agents call) and its unfinished lanes continue.
  const pendingCrew = resume?.crew && pendingToolUses(resume.transcript as MessageParam[]).some((tu) => tu.id === resume.crew!.toolUseId)
    ? resume.crew
    : null
  const events: CopilotEvent[] = resume ? eventsForResume(resume.events, pendingCrew ? new Set([pendingCrew.toolUseId]) : undefined) : []
  const inFlight = (prior?.events ?? []).filter((e) => e.type === 'tool' && e.status === 'running')
  /** A lane's own steps that were mid-flight (a create_widget to adopt, not rebuild). */
  const laneInFlight = (laneId: string): CopilotEvent[] => {
    for (const e of prior?.events ?? []) {
      if (e.type !== 'tool' || !e.crew) continue
      const lane = e.crew.lanes.find((l) => l.id === laneId)
      if (lane) return (lane.events ?? []).filter((x) => x.type === 'tool' && x.status === 'running')
    }
    return []
  }
  let crewState: CopilotRunProgress['crew'] = pendingCrew ? plain(pendingCrew) : undefined
  // Lanes count as progress for the attempt clock: a crew runs inside ONE director
  // round, so "no round completed" must not read as "this turn does not fit".
  let crewProgressed = false
  let usage: TokenUsage = resume?.usage ?? zeroUsage()
  let contextTokens = resume?.contextTokens
  let rounds = resume?.rounds ?? 0
  const roundsAtStart = rounds
  let transcript: MessageParam[] | undefined = resume?.transcript as MessageParam[] | undefined
  // The measurement round is round one of the TURN, which a resume already had.
  let firstRound = !resume

  // ── Checkpointing ──────────────────────────────────────────────────────
  let checkpointTimer: ReturnType<typeof setTimeout> | null = null
  let lastCheckpointAt = 0
  let checkpointChain: Promise<void> = Promise.resolve()
  const progressSnapshot = (): CopilotRunProgress => {
    let evs = plain(compactCrewEvents(events))
    // Bound the checkpoint: drop reasoning text first, then trim tool payloads.
    if (JSON.stringify(evs).length > PROGRESS_MAX_JSON_CHARS) {
      evs = evs.map((e) => (e.type === 'thinking' ? { ...e, text: e.text.slice(0, 400) } : e))
      if (JSON.stringify(evs).length > PROGRESS_MAX_JSON_CHARS) {
        evs = evs.map((e) => (e.type === 'tool' ? { ...e, resultText: (e.resultText ?? '').slice(0, 500), meta: undefined } : e))
      }
    }
    return {
      events: evs,
      usage,
      contextTokens,
      // Screenshots a tool showed the model never go into the checkpoint: every device
      // downloads it on every round. A resumed round sees a placeholder instead.
      transcript: transcript ? withoutImages(plain(transcript)) : undefined,
      rounds,
      ...(crewState ? { crew: boundCrewCheckpoint(plain(crewState)) } : {}),
      updatedAt: Date.now()
    }
  }
  const writeCheckpoint = () => {
    lastCheckpointAt = Date.now()
    const snapshot = progressSnapshot() as unknown as Json
    checkpointChain = checkpointChain
      .then(() => db.from('copilot_runs').update({ progress: snapshot }).eq('id', run.id).eq('status', 'running'))
      .then(({ error }) => {
        if (error) console.warn('[copilot-run] checkpoint failed', run.id, error.message)
      })
      .catch(() => {})
  }
  const checkpoint = (immediate: boolean) => {
    if (immediate) {
      if (checkpointTimer) {
        clearTimeout(checkpointTimer)
        checkpointTimer = null
      }
      writeCheckpoint()
      return
    }
    if (checkpointTimer) return
    const wait = Math.max(0, CHECKPOINT_MIN_INTERVAL_MS - (Date.now() - lastCheckpointAt))
    checkpointTimer = setTimeout(() => {
      checkpointTimer = null
      writeCheckpoint()
    }, wait)
  }

  // ── Settle helpers ─────────────────────────────────────────────────────
  const persist = async (turn: SettledTurn) => {
    await persistCopilotTurn(db, { userId, conversationId: run.conversation_id, turnId: run.turn_id, payload, turn, crewUsage: crewUsageOf(turn.events) })
  }
  const settleError = async (gate: CreditGate | null, outChars: number, code: CopilotRunErrorCode, extra: { message?: string, status?: number, balance?: number } = {}): Promise<CopilotRunOutcome> => {
    if (gate) await gate.finish({ usage, outChars, label })
    await persist({ status: 'error', events: failedEvents(events, code, extra.message), usage, durationMs: Date.now() - startedAt, runId: run.id })
    await markRun(db, run.id, { status: 'error', error: (extra.message ?? code).slice(0, 500), lease_until: null, pending_confirm: null })
    exec.attached?.({ type: '__error', code, ...extra })
    return { status: 'error', code }
  }

  // ── Context the prompt needs ───────────────────────────────────────────
  // The canvas through the user's own session when the route has one (see
  // withLayoutClient); the service role otherwise.
  const toolDb = exec.layoutDb ? withLayoutClient(db, exec.layoutDb) : db
  let screen: ActiveScreenPick | null = null
  // Why the canvas could not be read, kept apart from "this account has no canvas":
  // folding a failed read into `screen = null` made every widget tool tell the user
  // their workspace did not exist (a 42501 on workspace_layouts did exactly that).
  let screenError: string | null = null
  let connectionsSummary = ''
  let widgetsSummary = ''
  // The app group: the turn's <app_state> rides on the user message, so the cached
  // system prompt carries no widget list (it re-wrote the cache on every screen switch).
  const appScope = !!payload.scope.app && !!payload.originTab
  // "Undo that": the layout as this turn found it, kept only if the turn changes it.
  const layoutAtStart = appScope ? await layoutSnapshot(toolDb, userId) : null
  try {
    screen = await resolveActiveScreen(toolDb, userId, { activeScreenId: payload.activeScreenId, workspaceId: payload.workspaceId })
    const d = screen ? await readScreen(toolDb, userId, screen.screenId) : null
    if (!payload.context) widgetsSummary = (d?.widgets ?? []).map((w) => `- ${w.id}: ${w.title}`).join('\n')
  } catch (err) {
    screenError = err instanceof Error ? err.message : String(err)
    console.warn('[copilot-run] could not read the canvas', run.id, screenError)
  }
  try {
    const conns = await listConnections(db, userId)
    connectionsSummary = conns.map((c) => `- ${c.venueId} (${c.label})`).join('\n')
  } catch (err) {
    console.warn('[copilot-run] could not read connections', run.id, err instanceof Error ? err.message : err)
  }
  const system = buildCopilotSystemPrompt({
    connectionsSummary,
    widgetsSummary,
    tradingEnabled: payload.scope.connectors && payload.scope.trading,
    serverRun: true,
    crew: true,
    app: appScope,
    messages: !appScope && payload.scope.messages === true
  })
  const tuning = copilotTuningFor(model, payload.reasoningLevel)
  const fixedThinkingBudget = typeof tuning.thinking?.budget_tokens === 'number' ? tuning.thinking.budget_tokens : 0

  // ── Credit gate ────────────────────────────────────────────────────────
  let gate: CreditGate
  try {
    gate = await openCreditGateForUser(userId, {
      model,
      maxTokens: COPILOT_MAX_TOKENS,
      inputCap: estimateTokens(JSON.stringify(transcript ?? payload.history).length + system.length),
      rounds: COPILOT_MAX_ROUNDS,
      kind: 'copilot',
      route: exec.route,
      minOutputTokens: tuning.thinking ? Math.max(1024, fixedThinkingBudget + 256) : 256,
      ttlSeconds: RUN_HOLD_TTL_SECONDS
    })
  } catch (err) {
    const statusCode = (err as { statusCode?: number })?.statusCode
    if (statusCode === 402) {
      const balance = Number((err as { data?: { balance?: number } })?.data?.balance ?? 0)
      return settleError(null, 0, 'insufficient_credits', { status: 402, balance })
    }
    // Ledger unreachable etc. — leave the claim to the lease/attempts machinery.
    throw err
  }

  // ── Wiring ─────────────────────────────────────────────────────────────
  const recorder = createCopilotEventRecorder(() => events)
  let outChars = 0
  const ac = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    ac.abort()
  }, COPILOT_RUN_TIMEOUT_MS)
  const onExternalAbort = () => ac.abort()
  exec.signal?.addEventListener('abort', onExternalAbort, { once: true })
  if (exec.signal?.aborted) ac.abort()
  // Long tools/builds can span minutes without a round boundary. Stop must
  // interrupt those too, including when it comes from another device.
  let checkingCancellation=false
  const cancellationPoll=setInterval(()=>{
    if(checkingCancellation || ac.signal.aborted)return
    checkingCancellation=true
    void runWasCancelled(db,run.id).then(cancelled=>{if(cancelled)ac.abort()}).catch(()=>{}).finally(()=>{checkingCancellation=false})
  },1000)

  const laneStops = createLaneStops()

  const onProgress = (toolUseId: string, patch: Parameters<typeof recorder.onProgress>[1]) => {
    recorder.onProgress(toolUseId, patch)
    exec.attached?.({ type: 'progress', toolUseId, patch })
    checkpoint(true)
  }

  /**
   * Park on a human decision. The request goes on the row; any device the account
   * has open shows the dialog (the runs mirror) and answers through the confirm
   * route; this polls the row. A timeout is a decline — never an execution.
   */
  const waitForConfirm = async (toolUseId: string, request: CopilotConfirmRequest): Promise<boolean> => {
    const ask: CopilotRunConfirm = { toolUseId, request, askedAt: Date.now() }
    await markRun(db, run.id, { pending_confirm: ask as unknown as Json })
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS
    try {
      while (Date.now() < deadline) {
        if (ac.signal.aborted) return false
        await new Promise((r) => setTimeout(r, CONFIRM_POLL_MS))
        const { data } = await db.from('copilot_runs').select('pending_confirm, cancelled_at').eq('id', run.id).maybeSingle()
        if(ac.signal.aborted)return false
        if (data?.cancelled_at) return false
        const current = data?.pending_confirm as CopilotRunConfirm | null
        if (current?.toolUseId === toolUseId && current.decision) return current.decision === 'approved'
      }
      return false
    } finally {
      await markRun(db, run.id, { pending_confirm: null })
    }
  }

  // The tab that sent the turn carries out the calls that need the live app.
  const browser = appScope
    ? createBrowserCallBroker(db, {
        runId: run.id,
        userId,
        originTab: payload.originTab!,
        onProgress,
        signal: ac.signal,
        isAttached: () => exec.isAttached?.() ?? !!exec.attached
      })
    : undefined

  // One context object, held here too: the executor moves `screen` on switch_screen /
  // create_screen, and a crew's lanes start on whatever screen the director is on.
  const toolCtx: CopilotServerExecutorContext = {
    db: toolDb,
    userId,
    runId:run.id,
    signal:ac.signal,
    payload,
    screen,
    screenError,
    inFlight,
    onProgress,
    waitForConfirm,
    browser,
    userDb: exec.layoutDb
  }
  if (appScope) {
    // The app tools share the screen pointer with the rest of the executor: a
    // build_dashboard / switch_screen moves where create_widget lands next.
    const appCtx: ServerAppToolContext = {
      db: toolDb,
      userId,
      runId: run.id,
      conversationId: run.conversation_id,
      payload,
      get screen() { return toolCtx.screen },
      set screen(v) { toolCtx.screen = v },
      browser,
      signal:ac.signal
    }
    toolCtx.appTools = makeServerAppExecutor(appCtx)
  }
  const directorTools = makeCopilotServerExecutor(toolCtx)
  const client = new Anthropic({ apiKey: anthropicKey() }) as unknown as AnthropicLike

  // ── The crew (run_agents) ──────────────────────────────────────────────
  const onCrewOp = (toolUseId: string, op: CopilotCrewOp) => {
    recorder.onCrew(toolUseId, op)
    exec.attached?.({ type: 'crew', toolUseId, op })
    const structural = op.op === 'event'
      ? op.ev.kind === 'tool-run' || op.ev.kind === 'tool-result' || op.ev.kind === 'search-result' || op.ev.kind === 'text-stop'
      : op.op !== 'meta' || 'status' in op.meta
    checkpoint(structural)
  }
  let crewRunning = false
  const runCrew = async (input: Record<string, unknown>, toolUseId: string, resumed: boolean) => {
    if (crewRunning) return { content: 'A crew is already running in this step — call run_agents once, with every agent in it.', isError: true }
    crewRunning = true
    let stopPolling = () => {}
    try {
      const step = events.find((e) => e.type === 'tool' && e.useId === toolUseId)
      const resumeArg = resumed && pendingCrew?.toolUseId === toolUseId && step?.type === 'tool' && step.crew
        ? { crew: step.crew, lanes: pendingCrew.lanes as Record<string, CrewLaneCheckpoint> }
        : undefined
      if (crewState?.toolUseId !== toolUseId) crewState = { toolUseId, lanes: {} }
      const laneSystem = buildCrewLanePrompt({ connectionsSummary, widgetsSummary, serverRun: true })
      // The owner's per-lane Stop lands on crew_lane_stops from any device.
      stopPolling = pollLaneStops(db, { runKind: 'copilot', runId: run.id }, (laneId) => laneStops.stop(laneId))
      const laneTools = crewLaneClientTools({ connectors: payload.scope.connectors, widgets: payload.scope.widgets })
      const result = await runCopilotCrew({
        toolUseId,
        input,
        client,
        model: CREW_MODEL,
        tuning: CREW_TUNING,
        system: cachedSystem(laneSystem),
        serverTools: payload.webSearch ? COPILOT_SERVER_TOOLS : [],
        clientTools: laneTools,
        makeExecutor: (laneId, laneProgress) => makeCopilotServerExecutor({
          db: toolDb,
          userId,
          runId:run.id,
          signal:AbortSignal.any([laneStops.signalFor(laneId),ac.signal]),
          payload,
          screen: toolCtx.screen,
          screenError,
          inFlight: laneInFlight(laneId),
          onProgress: laneProgress,
          // Lanes have no trading tools; a confirmation can never be asked for.
          waitForConfirm: async () => false,
          solo: true
        }),
        onOp: (op) => onCrewOp(toolUseId, op),
        signal: ac.signal,
        laneSignal: (laneId) => laneStops.signalFor(laneId),
        openGate: async (_laneId, msgs) => {
          const laneGate = await openCreditGateForUser(userId, {
            model: CREW_MODEL,
            maxTokens: CREW_LANE_MAX_TOKENS,
            inputCap: estimateTokens(JSON.stringify(msgs).length + laneSystem.length + JSON.stringify(laneTools).length),
            rounds: CREW_LANE_MAX_ROUNDS,
            kind: 'copilot',
            route: exec.route,
            minOutputTokens: CREW_LANE_MIN_TOKENS,
            ttlSeconds: RUN_HOLD_TTL_SECONDS
          })
          return {
            maxTokens: laneGate.cappedMaxTokens,
            finish: async (laneUsage, laneOutChars) => {
              await laneGate.finish({ usage: laneUsage, outChars: laneOutChars, label: `${label} · crew` })
              return creditsFor(laneUsage, CREW_MODEL)
            }
          }
        },
        maxTokens: CREW_LANE_MAX_TOKENS,
        resume: resumeArg,
        onLaneCheckpoint: (laneId, state) => {
          crewProgressed = true
          if (crewState?.toolUseId === toolUseId) crewState.lanes[laneId] = state
          checkpoint(true)
        },
        creditsFor: (u) => creditsFor(u, CREW_MODEL)
      })
      return result
    } finally {
      stopPolling()
      crewRunning = false
    }
  }

  const executeTool: ToolExecutor = async (name, input, toolUseId, callCtx) => {
    ac.signal.throwIfAborted()
    if(await runWasCancelled(db,run.id)){ac.abort();ac.signal.throwIfAborted()}
    if (name === RUN_AGENTS_TOOL) return runCrew(input, toolUseId, !!callCtx?.resumed)
    if (callCtx?.resumed) {
      // Only a crew is safe to pick up mid-flight. Anything else that shared its round
      // is reported, not silently repeated (a trade must never run twice).
      return { content: 'This step was cut off by a restart before it returned. Check its effect (list_widgets, list_screens) before repeating it.', isError: true }
    }
    return directorTools(name, input, toolUseId)
  }

  const onEvent = (ev: LoopEvent) => {
    recorder.onEvent(ev)
    if (ev.kind === 'text-delta') outChars += ev.delta.length
    exec.attached?.({ type: 'event', ev })
    const structural = ev.kind === 'tool-run' || ev.kind === 'tool-result' || ev.kind === 'search-result' || ev.kind === 'text-stop' || ev.kind === 'thinking-stop' || ev.kind === 'refusal'
    checkpoint(structural)
  }

  try {
    await runCopilotAgentLoop({
      client,
      model,
      maxTokens: Math.min(COPILOT_MAX_TOKENS, gate.cappedMaxTokens),
      thinking: tuning.thinking,
      outputConfig: tuning.outputConfig,
      system: withSpokenTurn(cachedSystem(system), payload.spoken),
      messages: transcript ?? (payload.history as MessageParam[]),
      serverTools: payload.webSearch ? COPILOT_SERVER_TOOLS : [],
      clientTools: [
        ...copilotClientTools({
          connectors: payload.scope.connectors,
          widgets: payload.scope.widgets,
          trading: payload.scope.trading,
          app: appScope,
          messages: payload.scope.messages === true
        }),
        copilotCrewTool()
      ],
      executeTool,
      onEvent,
      onToolsStart: (msgs, names) => {
        // Checkpoint the round WITH its pending run_agents call: a crew runs for
        // minutes, and a resume must continue it rather than regenerate the round.
        if (!names.includes(RUN_AGENTS_TOOL)) return
        const tu = pendingToolUses(msgs).find((b) => b.name === RUN_AGENTS_TOOL)
        if (!tu?.id) return
        transcript = [...msgs]
        crewState = { toolUseId: tu.id, lanes: {} }
        checkpoint(true)
      },
      onUsage: (u) => {
        if (firstRound) {
          firstRound = false
          contextTokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens
        }
        usage = addUsage(usage, u)
        exec.attached?.({ type: 'usage', usage: u, first: contextTokens != null && totalTokens(usage) === totalTokens(u) })
      },
      onRound: (msgs, round) => {
        transcript = msgs
        crewState = undefined
        rounds = roundsAtStart + round
        checkpoint(true)
        // A Stop pressed on another device lands on the row; honour it between rounds.
        void runWasCancelled(db, run.id).then((cancelled) => {
          if (cancelled) ac.abort()
        })
      },
      maxRounds: Math.max(1, COPILOT_MAX_ROUNDS - roundsAtStart),
      phoneMaxRounds: Math.max(1, COPILOT_PHONE_MAX_ROUNDS - roundsAtStart),
      signal: ac.signal
    })

    // The loop finished — but "finished" is not "answered": a turn that emitted
    // nothing painted a blank block the user could neither read nor retry.
    if (!events.length) {
      clearTimeout(timeout)
      return await settleError(gate, outChars, 'interrupted')
    }
    clearTimeout(timeout)
    browser?.dispose()
    await gate.finish({ usage, outChars, label })
    const durationMs = Date.now() - startedAt
    const settled: SettledTurn = { status: 'done', events: settleOpenSteps(events), usage, durationMs, runId: run.id }
    await persist(settled)
    await markRun(db, run.id, { status: 'done', error: null, lease_until: null, pending_confirm: null, progress: progressSnapshot() as unknown as Json })
    await recordLayoutUndo(db, toolDb, run.id, userId, layoutAtStart)
    exec.attached?.({ type: '__done', usage, durationMs })
    if (!exec.attached) {
      // Nobody was watching: tell the lock screen the work is done (best-effort).
      await pushToUser(db, userId, {
        title: 'Copilot finished',
        body: (payload.userText || 'Your Copilot request').slice(0, 120),
        topic: 'system',
        tag: `copilot:${run.conversation_id}`,
        url: '/?copilot',
        data: { conversationId: run.conversation_id }
      }).catch(() => {})
    }
    return { status: 'done' }
  } catch (err) {
    clearTimeout(timeout)
    if (ac.signal.aborted) {
      // Three very different reasons end in the same abort. Our own clock, a
      // deliberate Stop, or the attached browser going away.
      const external = exec.signal?.aborted
      const reason = external ? (exec.abortReason?.() ?? 'cancel') : null
      const cancelledOnRow = await runWasCancelled(db, run.id)
      if (cancelledOnRow || reason === 'cancel') {
        await gate.finish({ usage, outChars, label })
        // Stop keeps what was produced, exactly as the browser's Stop does.
        await persist({ status: 'done', events: settleOpenSteps(events), usage, durationMs: Date.now() - startedAt, runId: run.id })
        await markRun(db, run.id, { status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null, pending_confirm: null })
        await recordLayoutUndo(db, toolDb, run.id, userId, layoutAtStart)
        return { status: 'cancelled' }
      }
      if (reason === 'detach' || (timedOut && (rounds > roundsAtStart || crewProgressed))) {
        // Progress survives on the row; the next sweep resumes from the checkpoint.
        await gate.finish({ usage, outChars, label })
        await checkpointChain
        await db.from('copilot_runs').update({ progress: progressSnapshot() as unknown as Json, status: 'queued', lease_until: null }).eq('id', run.id).eq('status', 'running').is('cancelled_at', null)
        return { status: 'requeued' }
      }
      // Timed out without completing a single round: this turn does not fit.
      return await settleError(gate, outChars, 'timeout')
    }
    const mapped = errorCodeFor(err, exec.route)
    console.warn('[copilot-run] turn failed', run.id, mapped.code, mapped.message ?? '')
    return await settleError(gate, outChars, mapped.code, mapped)
  } finally {
    clearInterval(cancellationPoll)
    // Every open browser call resolves now: a "yes" that arrives later must find no
    // one waiting (its claim fails, nothing is sent).
    browser?.dispose()
    exec.signal?.removeEventListener('abort', onExternalAbort)
    if (checkpointTimer) clearTimeout(checkpointTimer)
    await checkpointChain
  }
}

/** A transcript with every tool-result image replaced by a short placeholder. */
function withoutImages(msgs: MessageParam[]): MessageParam[] {
  return msgs.map((m) => {
    if (!Array.isArray(m.content)) return m
    return {
      ...m,
      content: (m.content as Array<Record<string, unknown>>).map((block) => {
        if (block?.type !== 'tool_result' || !Array.isArray(block.content)) return block
        const parts = block.content as Array<Record<string, unknown>>
        if (!parts.some((p) => p?.type === 'image')) return block
        return {
          ...block,
          content: parts.map((p) => (p?.type === 'image' ? { type: 'text', text: '[image omitted after a reconnect — call look again if you need to see it]' } : p))
        }
      })
    }
  })
}

/**
 * The undo snapshot for a settled run: the layout as the run found it, kept only when
 * the layout changed while it ran, plus the revision it ended on (the undo applies only
 * while nothing has changed since). Its own write, AFTER the row settled: deploys ship
 * before migrations, and a missing column must never keep a turn from settling.
 * Never throws.
 */
async function recordLayoutUndo(db: Db, layoutDb: Db, runId: string, userId: string, before: { layout: unknown, rev: number } | null): Promise<void> {
  if (!before) return
  try {
    const now = await layoutSnapshot(layoutDb, userId)
    if (!now || now.rev === before.rev) return
    const { error } = await db.from('copilot_runs').update({ layout_before: before.layout as Json, layout_after_rev: now.rev }).eq('id', runId)
    if (error && !/layout_before|layout_after_rev/.test(error.message)) console.warn('[copilot-run] could not keep the undo snapshot', runId, error.message)
  } catch {
    /* undo is a convenience, never a precondition */
  }
}

/**
 * The owner pressed Stop on a run that is not attached to any worker right now (it
 * sits 'queued' waiting for a sweep, or its worker died). Settle the turn with what
 * the checkpoint holds so the conversation shows a finished, readable answer instead
 * of a spinner, and mark the row cancelled so no sweep resumes it.
 */
export async function cancelDetachedCopilotRun(db: Db, run: CopilotRunRow): Promise<void> {
  const progress = readRunProgress(run.progress)
  const payload = run.payload as unknown as CopilotRunPayload
  await persistCopilotTurn(db, {
    userId: run.user_id,
    conversationId: run.conversation_id,
    turnId: run.turn_id,
    payload,
    turn: {
      status: 'done',
      events: settleOpenSteps(progress?.events ?? []),
      usage: progress?.usage ?? zeroUsage(),
      durationMs: Math.max(0, Date.now() - Date.parse(run.created_at)),
      runId: run.id
    }
  })
  await markRun(db, run.id, { status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null, pending_confirm: null })
}

/** Mark a run the sweep gave up on: the turn shows the failure and offers a retry. */
export async function failCopilotRun(db: Db, run: CopilotRunRow, code: CopilotRunErrorCode, message?: string): Promise<void> {
  const progress = readRunProgress(run.progress)
  const payload = run.payload as unknown as CopilotRunPayload
  await persistCopilotTurn(db, {
    userId: run.user_id,
    conversationId: run.conversation_id,
    turnId: run.turn_id,
    payload,
    turn: {
      status: 'error',
      events: failedEvents(progress?.events ?? [], code, message),
      usage: progress?.usage ?? zeroUsage(),
      durationMs: Math.max(0, Date.now() - Date.parse(run.created_at)),
      runId: run.id
    }
  }).catch((err) => console.error('[copilot-run] could not persist the failure', run.id, err))
  await markRun(db, run.id, { status: 'error', error: (message ?? code).slice(0, 500), lease_until: null, pending_confirm: null })
}

/** The conversation doc a run belongs to still exists (not tombstoned). */
export async function conversationExists(db: Db, userId: string, conversationId: string): Promise<boolean> {
  const doc = await readUserDoc<unknown>(db, userId, 'copilot', conversationId).catch(() => undefined)
  return doc !== null
}
