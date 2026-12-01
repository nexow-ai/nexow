// The durable Copilot RUN contract — shared by the browser (which starts a run and
// mirrors it), the run route (which executes it while the browser is attached) and the
// copilot:run sweep (which finishes it when no browser is left).
//
// A run is ONE assistant turn of ONE conversation, recorded as a `copilot_runs` row
// before the model is called. The row carries everything the turn needs (`payload`),
// so a worker that never saw the browser can run it; and a checkpoint of what it has
// done so far (`progress`), so a run rescued mid-way RESUMES from its last completed
// round instead of starting over — and so every other signed-in device can paint the
// live timeline while it is running. When the turn settles, the server writes the
// assistant message into the replicated conversation doc ('copilot' collection) and
// flips the row to 'done'; replication delivers the finished chat to every device.
//
// Pure types + validators — no I/O — so both sides and the tests import it freely.

import type { TokenUsage } from '~/codegen/usage'
import type { LoopEvent } from './copilotAgentLoop'
import { COPILOT_SPOKEN_PERSONA_MAX, isCopilotModel, isCopilotReasoningLevel, type CopilotReasoningLevel } from './copilotContract'
import type { CopilotCrewOp, CopilotEvent, CopilotMessage, CopilotToolProgress } from './copilotTypes'
import { isNexowModel, normalizeModelId } from '~/ai/models'

export type CopilotRunStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

/** An Anthropic message param as the loop sees it (role + opaque content). */
export interface RunMessageParam {
  role: 'user' | 'assistant'
  content: unknown
}

/** Which client tool groups the turn offers (mirrors CopilotToolScope). */
export interface CopilotRunScope {
  connectors: boolean
  widgets: boolean
  trading: boolean
  /** The `app` group. Only ever true for a client that sent `browserTools` — the app
   *  tools are carried out by that tab, and an older tab could never answer them. */
  app?: boolean
  /** The server's own `messages` tool (Nexow DMs and groups), for a client without
   *  the app group — the mobile app asks for it. Never set together with `app`. */
  messages?: boolean
}

/** The app as the user saw it when they sent (appStateSummary) — the user turn's
 *  <app_state> block, capped. */
export const COPILOT_RUN_CONTEXT_MAX = 2000

/**
 * Everything a worker needs to run the turn with no browser on the other end.
 * Stored on the row at creation; never mutated by the run itself.
 */
export interface CopilotRunPayload {
  model: string
  reasoningLevel: CopilotReasoningLevel
  webSearch: boolean
  scope: CopilotRunScope
  /** The conversation up to AND INCLUDING the new user turn, in Anthropic shape (what
   *  buildHistory produced in the browser — attachments already inlined). */
  history: RunMessageParam[]
  /** The user's typed text for this turn (ledger label, conversation title fallback). */
  userText: string
  /** The user message as it sits in the conversation doc, so a server settle can
   *  recreate it when the browser's send-time persist never flushed. */
  userMessage: CopilotMessage
  /** Where widget tools act: the screen the user was looking at when they sent. */
  activeScreenId?: string
  workspaceId?: string
  /** Set on a turn the user SPOKE to Kwami: answered for the ear (see withSpokenTurn). */
  spoken?: { persona: string }
  /** The tab that sent the turn (sync/outbox originId) — the ONLY tab that carries out
   *  the turn's browser calls. Present only when the client can answer them. */
  originTab?: string
  /** The user turn's <app_state> text (already inside `history`); kept for the prompt
   *  choice (no widget list in the cached system prompt when present). */
  context?: string
  /** The user's default image / video models (generate_media without a `model`). */
  mediaModels?: { image?: string; video?: string }
}

/**
 * The run's checkpoint. Written by the executor at every round boundary (and
 * throttled between them for live text), read by other devices to paint the turn and
 * by a rescuing worker to resume it.
 */
export interface CopilotRunProgress {
  /** The timeline so far — the assistant message's `events`. */
  events: CopilotEvent[]
  /** Tokens spent so far, across rounds. */
  usage: TokenUsage
  /** Round-1 prompt size (system + history), the conversation's context measurement. */
  contextTokens?: number
  /** The loop's Anthropic transcript AFTER the last completed round — resume seed. Only
   *  present on round boundaries; absent means "no completed round yet" (start over). */
  transcript?: RunMessageParam[]
  /** How many rounds have completed. */
  rounds: number
  /**
   * Set while a crew runs: the transcript at the round's START (the director's
   * run_agents call pending, see runCopilotAgentLoop's onToolsStart) and each lane's own
   * state. A resume re-executes the pending call and continues the unfinished lanes
   * instead of regenerating the round and starting every agent again.
   */
  crew?: {
    /** The run_agents tool_use id the transcript's last turn is waiting on. */
    toolUseId: string
    lanes: Record<string, {
      status: 'waiting' | 'working' | 'done' | 'failed' | 'stopped'
      transcript?: RunMessageParam[]
      rounds?: number
      report?: string
      usage?: TokenUsage
    }>
  }
  updatedAt: number
}

/**
 * A consequential action waiting on a human. Stored on the row so ANY device the
 * account has open can show the confirmation dialog; the run polls for `decision`.
 */
export interface CopilotRunConfirm {
  toolUseId: string
  request:
    | {
        kind: 'order' | 'closePosition'
        venue: string
        account?: string
        symbol: string
        side?: 'buy' | 'sell' | 'long' | 'short'
        units?: number
        type?: 'market' | 'limit'
        price?: number
      }
    | {
        /** A Nexow message (the server `messages` tool's send). */
        kind: 'message'
        to: string
        group?: boolean
        text: string
      }
  askedAt: number
  decision?: 'approved' | 'declined'
  decidedAt?: number
}

/** Machine-readable reason a server-run turn failed — the client translates it. */
export type CopilotRunErrorCode =
  | 'insufficient_credits'
  | 'ai_unavailable'
  | 'ai_rate_limited'
  | 'timeout'
  | 'interrupted'
  | 'cancelled'
  | 'failed'

// ───────────────────────────── stream frames ─────────────────────────────

/** What the run route streams to the attached browser (NDJSON, one frame per line). */
export type CopilotRunFrame =
  /** First frame: the row id, so the client can cancel/confirm by id. */
  | { type: 'run', id: string }
  /** Keep-alive while a long tool (a widget build) produces no events — the client's
   *  stall guard would otherwise read minutes of silence as a dead connection. */
  | { type: 'ping' }
  | { type: 'event', ev: LoopEvent }
  | { type: 'progress', toolUseId: string, patch: CopilotToolProgress }
  /** A crew operation on the run_agents step `toolUseId` (see CopilotCrewOp). */
  | { type: 'crew', toolUseId: string, op: CopilotCrewOp }
  /** Per-round usage, `first` on the round whose input is exactly system + history. */
  | { type: 'usage', usage: TokenUsage, first: boolean }
  /** The turn settled server-side; the conversation doc is already written. */
  | { type: '__done', usage: TokenUsage, durationMs: number }
  /** The turn failed server-side; `code` is what the client should say. Also already
   *  written into the conversation doc. */
  | { type: '__error', code: CopilotRunErrorCode, message?: string, status?: number, balance?: number }

// ───────────────────────────── validation ────────────────────────────────

export const COPILOT_MAX_HISTORY_MESSAGES = 400

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Validate a run request body into a payload, or return the violation. The route
 * trusts nothing about the body beyond what this admits; the size cap is the guard
 * middleware's (MAX_BODY_BYTES), not this module's.
 */
export function validateCopilotRunBody(body: unknown): { ok: true, payload: CopilotRunPayload, conversationId: string, turnId: string } | { ok: false, message: string } {
  if (!isRecord(body)) return { ok: false, message: 'Missing body' }
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : ''
  const turnId = typeof body.turnId === 'string' ? body.turnId.trim() : ''
  if (!conversationId || conversationId.length > 128) return { ok: false, message: 'Missing conversationId' }
  if (!turnId || turnId.length > 128) return { ok: false, message: 'Missing turnId' }

  const history = Array.isArray(body.history) ? body.history : []
  if (!history.length) return { ok: false, message: 'Missing history' }
  if (history.length > COPILOT_MAX_HISTORY_MESSAGES) return { ok: false, message: 'History too long' }
  for (const m of history) {
    if (!isRecord(m) || (m.role !== 'user' && m.role !== 'assistant') || m.content == null) {
      return { ok: false, message: 'Malformed history' }
    }
  }
  const last = history[history.length - 1] as RunMessageParam
  if (last.role !== 'user') return { ok: false, message: 'History must end on the user turn' }

  const userMessage = body.userMessage
  if (!isRecord(userMessage) || typeof userMessage.id !== 'string' || userMessage.role !== 'user') {
    return { ok: false, message: 'Missing userMessage' }
  }

  const model = typeof body.model === 'string' && isCopilotModel(normalizeModelId(body.model)) ? normalizeModelId(body.model) : ''
  if (!model) return { ok: false, message: 'Unknown model' }
  const reasoningLevel = isCopilotReasoningLevel(body.reasoningLevel) ? body.reasoningLevel : 'balanced'
  const scopeIn = isRecord(body.scope) ? body.scope : {}
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : undefined)
  // The app group needs a tab that answers browser calls: offered only to a client that
  // says it can AND names the tab that will.
  const originTab = body.browserTools === true ? str(body.originTab, 64)?.trim() || undefined : undefined
  const scope: CopilotRunScope = {
    connectors: scopeIn.connectors !== false,
    widgets: scopeIn.widgets !== false,
    trading: scopeIn.trading === true,
    ...(originTab && scopeIn.app === true ? { app: true } : {}),
    ...(!(originTab && scopeIn.app === true) && scopeIn.messages === true ? { messages: true } : {})
  }
  const context = typeof body.context === 'string' && body.context.trim()
    ? body.context.slice(0, COPILOT_RUN_CONTEXT_MAX)
    : undefined

  return {
    ok: true,
    conversationId,
    turnId,
    payload: {
      model,
      reasoningLevel,
      webSearch: body.webSearch !== false,
      scope,
      history: history as RunMessageParam[],
      userText: (str(body.userText, 20_000) ?? '').trim(),
      userMessage: userMessage as unknown as CopilotMessage,
      activeScreenId: str(body.activeScreenId, 128),
      workspaceId: str(body.workspaceId, 128),
      ...(isRecord(body.spoken) ? { spoken: { persona: (typeof body.spoken.persona === 'string' ? body.spoken.persona : '').slice(0, COPILOT_SPOKEN_PERSONA_MAX) } } : {}),
      ...(originTab ? { originTab } : {}),
      ...(context ? { context } : {}),
      ...(isRecord(body.mediaModels)
        ? {
            mediaModels: {
              ...(isNexowModel(body.mediaModels.image, 'image') ? { image: body.mediaModels.image } : {}),
              ...(isNexowModel(body.mediaModels.video, 'video') ? { video: body.mediaModels.video } : {})
            }
          }
        : {})
    }
  }
}

/** Parse one NDJSON line from the run route. Null for blank/unparseable lines. */
export function parseCopilotRunFrame(line: string): CopilotRunFrame | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const obj = JSON.parse(trimmed) as { type?: unknown }
    return typeof obj?.type === 'string' ? (obj as CopilotRunFrame) : null
  } catch {
    return null
  }
}

/** The progress checkpoint a run row carries, defensively typed. */
export function readRunProgress(raw: unknown): CopilotRunProgress | null {
  if (!isRecord(raw) || !Array.isArray(raw.events)) return null
  return raw as unknown as CopilotRunProgress
}

/** True for a row whose turn is still being worked on somewhere. */
export function isActiveRunStatus(status: string): status is 'queued' | 'running' {
  return status === 'queued' || status === 'running'
}

/**
 * How long a run row may go untouched before a device stops believing it is alive.
 * The route/sweep heartbeat the lease every few tens of seconds; well beyond any
 * healthy gap (mirrors useWidgetBuildJobs' STALE_BUILD_MS reasoning).
 */
export const STALE_RUN_MS = 15 * 60_000
