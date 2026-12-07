// AI codegen proxy. Keeps the Anthropic key server-side and streams the generated
// widget module source back to the browser as plain text.
//
// Generation runs through the shared widget tool loop (the same one private/BYOK
// mode runs in the browser), so the model can pull deep venue references on demand
// via get_venue_doc — read here from the Nitro server-asset docs tree. Intermediate
// tool-call turns are separated from the final code by a turn-reset marker the
// client transport strips.

import { WIDGET_CONTRACT_PROMPT, WIDGET_CHAT_SYSTEM, buildGenerationPrompt, buildVerifierLint, type GenProvider } from '../../../app/codegen/widgetPrompt'
import {
  runWidgetToolLoop,
  widgetGenerationTools,
  CHAT_MAX_ROUNDS,
  CHAT_SLICE_ROUNDS,
  LoopYield,
  SUBAGENT_ROUND_BUDGET,
  WIDGET_CHAT_TOOLS,
  WEB_SEARCH_TOOL,
  type ChatTurn,
  type LoopCheckpoint
} from '../../../app/codegen/widgetToolLoop'
import { CodegenOutputTruncatedError } from '../../../app/codegen/credits'
import { BUILD_STREAM_KEEPALIVE_MS } from '../../../app/codegen/streamWatchdog'
import {
  formatProbeFailure,
  formatProbeResult,
  probeRequestFrom,
  unprobedHttpUrls,
  unprobedTreeWarning,
  writeWidgetToolResult
} from '../../../app/codegen/probe'
import { openHttpFetch } from '../../utils/openHttp'
import { buildTurnEffort, codegenMinOutputTokens, turnModel, CODEGEN_MAX_TOKENS } from '../../../app/codegen/config'
import { isGreenfieldTree } from '../../../app/codegen/turnPlanner'
import { parseTeamMode, teamReserveOutputTokens } from '../../../app/codegen/teamMode'
import { createTurnTimer } from '../../../app/codegen/turnTimings'
import { addUsage, encodeUsageTrailer, totalTokens, zeroUsage } from '../../../app/codegen/usage'
import { TOOL_RESULT_WIRE_CHARS, encodeActivity, toolInputLabel } from '../../../app/codegen/activity'
import { boundToolInput, createTurnRecorder, type ToolCallContext, type ToolExecution } from '../../../app/codegen/turnEvents'
import { loadServerDoc } from '../../utils/connectionDocs'
import { loadServerPublicApiDirectory } from '../../utils/publicApiDirectory'
import { formatApiSearchResults, searchPublicApis } from '../../../app/codegen/publicApiSearch'
import {
  WIDGET_BUILD_ATTACHED_MAX_MS,
  widgetBuildStallMs,
  DETACH_MAX_REMAINING_MS,
  buildEffortOverride,
  buildModelOverride,
  buildPlannerEnabled,
  chatInputChars,
  validateWidgetGenerateBody,
  validateWidgetChatBody
} from '../../utils/requestGuards'
import { preflightBackend } from '../../utils/widgetApps/preflight'
import { appCloudflareEnv } from '../../utils/widgetApps/appRoutes'
import { chooseEngine } from '../../utils/widgetApps/engine'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { readBoolEnvDefault } from '../../utils/runtimeEnv'
import { closeAiTextStream, failAiTextStream } from '../../utils/aiStreamFrames'
import { openCreditGate, openCreditGateForUser, estimateTokens, type CreditGate } from '../../utils/billing/credits'
import { noteCollabSpend, resolveCollabPayer } from '../../utils/collabBilling'
import { creditsFor } from '~/codegen/credits'
import { changeMeta, createRepoDraft, isRepoTool } from '../../../app/codegen/repoDraft'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '../../../app/widgets/files'
import type { TokenUsage } from '~/codegen/usage'
import { serviceRoleClient } from '../../utils/supabaseService'
import { requireUserId } from '../../utils/requestUser'
import type { WidgetTurnRequest } from '../../utils/widgetTurn'
import { applyWidgetTurn } from '../../utils/turnRequest'
import { createProgressPump } from '../../utils/widgetBuildProgress'
import {
  BUILD_MAX_REPAIR_ROUNDS,
  createBuildJob,
  createCheckpointWriter,
  buildHoldTtlSeconds,
  createSliceBudget,
  createStallWatch,
  finishGenerationResult,
  freshLoopCheckpoint,
  isTransientUpstream,
  makeBuildCheckpoint,
  pushProgress,
  jobWasCancelled,
  markJobError,
  parkForRetry,
  requeueContinuation,
  reportTurnTimings,
  withBackendsOffNote,
  requeueJob,
  resumeNoteFor,
  startLeaseHeartbeat,
  type BuildCheckpoint,
  type WidgetBuildPayload
} from '../../utils/widgetBuildJobs'
import { DRAFT_CHECK_TIMEOUT_MS, decodeFindings } from '../../../app/widgets/draftCheck'
import { BROWSER_TOOL_TIMEOUT_RESULT, type PendingBrowserTool } from '../../../app/codegen/replTool'
import { createSerialQueue, waitForBrowserTool, type BrowserToolDb } from '../../utils/widgetBrowserTool'
import { pollLaneStops } from '../../utils/crewLaneStops'
import { createLaneStops } from '../../../app/crew/crewStops'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { resolveNexowModel } from '~/ai/models'

interface GenerateBody {
  prompt?: string
  previousCode?: string
  /** Chat mode, plan mode: the turn plans and changes no files (see PLAN_MODE_ADDENDUM). */
  plan?: boolean
  /** Chat mode: the file paths the user @-mentioned, inlined in full by the client's turn
   *  builder (web) or by messagesForTurn (mobile); carried to the durable job for the record. */
  mentionedFiles?: string[]
  /** Chat mode: the widget's CURRENT file tree, which the file tools edit. The prompt
   *  inlines (or indexes) the same tree for the model to read, but the draft the tools
   *  operate on needs the real bytes — seeded from nothing, every edit_file fails and
   *  the helper files of an existing multi-file widget are invisible, so a turn that
   *  only rewrote index.js committed a tree with its libs missing. */
  previousFiles?: WidgetFile[]
  history?: { prompt: string }[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  model?: string
  /** The turn's idempotency key (chat mode). Lets the client cancel this turn by name and
   *  lets a server-side rescue recognize a turn it already persisted. */
  turnId?: string
  /** Chat mode: the full conversation (prior turns as plain text + the current user
   *  turn already built with its context — a content-block list when that turn
   *  carries attachments). When present the route runs the chat loop
   *  (WIDGET_CHAT_SYSTEM + write_widget) instead of one-shot generation. */
  messages?: ChatTurn[]
  /** Short human label for the credit-ledger event (the raw user message). */
  label?: string
  /** Set when this turn is being sent on someone else's LIVE SHARED SCREEN.
   *  Advisory from the client; the server re-derives who actually pays, whether
   *  the sender may write at all, and whether the host's budget is spent. */
  collabSessionId?: string
  /** Fast-response toggle: skip extended thinking for a quicker/cheaper reply. */
  fast?: boolean
  /** Deep-think toggle: raise the output effort so the model reasons harder. */
  deep?: boolean
  /** Web-search toggle: expose Anthropic's web_search server tool (chat mode). */
  webSearch?: boolean
  /** Fast mode: 'fast' runs the turn on FAST_CODEGEN_MODEL at fast output speed,
   *  whatever `model` says (see turnModel). */
  speed?: string
  /** The composer's Turbo button: 'solo' = one agent, 'turbo' = a parallel team of up to
   *  TURBO_MAX_AGENTS (see ~/codegen/teamMode). Absent (mobile app, Copilot, older tabs) =
   *  the original width. */
  team?: string
  /** The widget this chat turn builds — enables the durable background-build job
   *  (a disconnect requeues the turn for the widgets:build sweep instead of losing
   *  it). Absent on one-shot generation and on older clients. */
  widgetId?: string
  /** The raw user message of this turn, uncapped (version prompt / detached chat
   *  turn); `label` stays the capped ledger copy. */
  userText?: string
  /** A chat turn for the server to assemble (the mobile app): the request and its
   *  prior turns. Becomes `messages` — see utils/widgetTurn.ts. */
  turn?: WidgetTurnRequest
}

// Mirror of the client cap (useWidgetAI) so a doc reads the same length whichever
// side runs the loop.
const MAX_DOC_CHARS = 16000
const TURN_RESET = '\f'

export default defineEventHandler(async (event) => {
  // Strangers are refused before their input is read; the credit gate below checks again (memoized).
  await requireUserId(event, 'Sign in to use platform AI')
  const apiKey = platformAiKey(event)
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'AI platform key not configured (set NUXT_OPENROUTER_API_KEY)'
    })
  }

  const body = await readBody<GenerateBody>(event)
  // A client that cannot assemble a chat turn sends `turn`; the route builds the same
  // messages the web would — venue context included — so everything below runs the
  // ordinary chat path (utils/turnRequest.ts, shared with the pre-warm route).
  // The mobile app sends `turn` for the server to assemble; the web never does. Read
  // before applyWidgetTurn fills `messages` in.
  const fromApp = Boolean(body?.turn)
  if (body) await applyWidgetTurn(event, body)
  // Chat mode carries the conversation in `messages`; one-shot mode a single `prompt`.
  const isChat = Array.isArray(body?.messages) && body.messages.length > 0
  const prompt = (body?.prompt ?? '').trim()
  if (!isChat && !prompt) {
    throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  }

  // Per-field size caps: reject a single oversized field that slipped under the
  // middleware's total byte cap before it inflates the (key-spending) Opus call.
  const violation = isChat ? validateWidgetChatBody(body) : validateWidgetGenerateBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // Honor the user's model choice (platform mode forwards it); fall back to the
  // default and reject anything not in our allow-list so the body can't pin an
  // arbitrary/expensive model.
  //
  // Turbo overrides the pick: fast mode runs on one model, and is billed under its own id.
  const { model, billingModel, speed } = turnModel(
    buildModelOverride() ?? resolveNexowModel(body?.model),
    body?.speed
  )

  const team = parseTeamMode(body?.team)

  const client = platformClient(apiKey)
  // One-shot mode builds a single user message; chat mode seeds the loop with the
  // conversation the client sent (`messages`) and uses the conversation-mode system.
  const system = isChat ? WIDGET_CHAT_SYSTEM : WIDGET_CONTRACT_PROMPT
  const userContent = isChat
    ? ''
    : buildGenerationPrompt({
        prompt,
        previousCode: body?.previousCode,
        history: body?.history,
        providers: body?.providers,
        docIndex: body?.docIndex
      })
  // Attachments make this more than a sum of string lengths — see chatInputChars.
  const inputChars = isChat ? chatInputChars(body.messages) : userContent.length
  // Short label for the credit-ledger event (chat sends the raw user message).
  const label = isChat ? ((body.label ?? '').trim().slice(0, 200) || 'widget chat') : prompt

  // Only the doc paths the client advertised are readable, and only from the
  // bundled docs tree (storage can't escape its mount) — so a tool call can't be
  // steered at arbitrary server files.
  const allowed = new Set((body?.docIndex ?? []).flatMap((d) => d.paths ?? []))
  const hasDocs = allowed.size > 0
  // Chat always exposes write_widget, and a build turn may follow doc reads with a
  // confirmation turn, so it can run a few more rounds than one-shot generation.
  // One-shot now always carries probe_url (endpoint verification), so even a
  // no-docs generation needs room for a probe round or two before the code turn.
  // A chat build is bounded by rounds, not by a clock: it runs as many slices as it needs
  // (see WIDGET_BUILD_SLICE_MS), so a large one has the rounds to plan, delegate, integrate
  // and review.
  const maxRounds = isChat ? CHAT_MAX_ROUNDS : hasDocs ? 5 : 3

  // Credit reserve + durable job creation used to run BEFORE this handler returned its
  // ReadableStream. That blocked response headers on ledger/DB latency, and the client's
  // AI_STREAM_OPEN_MS deadline (60s) then aborted with "the reply never arrived" — with
  // no job row to rescue, because createBuildJob had not run yet. Both now happen inside
  // start() AFTER an immediate phase ping flushes headers. Auth still runs here so an
  // anonymous caller gets a real HTTP 401 (status is spent once the stream opens).
  const thinkingOn = !body.fast
  // Cookie on the web, `Authorization: Bearer` from the mobile app — see requestUser.ts.
  const userId = await requireUserId(event, 'Sign in to use platform AI')

  // Durable-build bookkeeping: a chat turn bound to a widget is recorded as a job
  // once the stream is open (see start()). Attached completion just marks it done
  // (the client commits the result as always); a disconnect REQUEUES it for the
  // widgets:build sweep, which re-runs the turn detached and persists the outcome
  // server-side — so closing the app mid-build no longer loses the widget.
  // Best-effort: a jobs outage degrades to the old (connection-bound) behavior,
  // never blocks the generation.
  // The widget the turn builds, whatever the mode: the Stats tab files the spend under it.
  const activityWidgetId =
    typeof body.widgetId === 'string' && body.widgetId.length > 0 && body.widgetId.length <= 128
      ? body.widgetId
      : null
  const widgetId = isChat ? activityWidgetId : null
  // serviceRoleClient() THROWS when the server key is missing/rotated. Degrade to
  // connection-bound behaviour instead of failing the whole turn.
  let jobDb: ReturnType<typeof serviceRoleClient> | null = null
  if (widgetId) {
    try {
      jobDb = serviceRoleClient()
    } catch (err) {
      console.error('[widget-build] no service-role client — durable builds disabled for this request', err)
      jobDb = null
    }
  }
  // The turn's idempotency key: the client generates it so it can cancel BY TURN (it never
  // learns the job id) and so a rescue can recognize a turn it already persisted.
  const turnId = typeof body.turnId === 'string' && body.turnId.length > 0 && body.turnId.length <= 200
    ? body.turnId
    : null
  let jobId: string | null = null
  // Opened inside start() after headers flush — cancel() / success paths null-check it.
  let gate: CreditGate | null = null
  let collabPayer: Awaited<ReturnType<typeof resolveCollabPayer>> = null

  /**
   * Settle the credit hold, and — for a collaborator's turn — add what it cost to
   * the host's session budget.
   *
   * One helper rather than three call sites, because a terminal path that settled
   * the gate but forgot the budget would let a guest prompt forever against a cap
   * that never moves.
   */
  async function settleGate(u: TokenUsage, chars: number): Promise<void> {
    if (!gate) return
    await gate.finish({ usage: u, outChars: chars, label })
    if (collabPayer) await noteCollabSpend(collabPayer.sessionId, creditsFor(u, billingModel))
  }

  // The chat's write_widget tool streams its module source back to the browser as a
  // `widget` activity record (see codegen/activity.ts); wired once the stream opens.
  let emitWidgetCode: (code: string, files?: WidgetFile[] | null) => void = () => {}
  // run_js: the console the call needs is in the user's tab. Announced on the wire (the
  // attached tab answers at once) AND parked on the job row (another device, or a tab
  // that reconnects, finds it there); the loop polls the row — see widgetBrowserTool.
  let emitBrowserTool: (ask: PendingBrowserTool) => void = () => {}
  // ONE parked call at a time: the row has a single `pending_tool` slot, so two run_js
  // calls in one round (parallel siblings, two subagents) would overwrite each other and
  // the first would wait out its timeout. Chained, each parks only once the last settled.
  const parkInTurn = createSerialQueue()

  // DETACH-ON-DISCONNECT bookkeeping (see cancel() below). Mirrors the sweep's own
  // action-tracking (server/utils/widgetBuildJobs.ts's runBuildJob) so a detached
  // finish has the same shape to persist that a rescue would build — dead weight on
  // the ordinary attached path (the client tracks its own actions from the streamed
  // activity records), but there is nothing else to hand finishGenerationResult here.
  let capturedCode: string | null = null
  let capturedFiles: WidgetFile[] | null = null
  let capturedThinking = ''
  let capturedApiSpec: WidgetApiSpec | null = null
  // The turn's timeline, recorded here the same way the browser records it from the
  // wire, so a detached finish persists the transcript a connected tab would have.
  const recorder = createTurnRecorder()
  // Its live checkpoint on the job row (widget_build_jobs.progress) — what another device,
  // or this one after a reload, renders while the turn runs. Armed once the job exists.
  let pump: ReturnType<typeof createProgressPump> | null = null
  // DURABLE SLICING (chat turns with a job): the resumable checkpoint after every round, the
  // lease heartbeat, and the slice's clock + purse. A slice that runs WIDGET_BUILD_SLICE_MS or
  // spends most of its hold hands the turn to the next slice instead of failing it.
  let checkpoints: ReturnType<typeof createCheckpointWriter> | null = null
  let stopHeartbeat: (() => void) | null = null
  // The owner's per-agent Stop, from any device (crew_lane_stops) — polled while a job runs.
  const laneStops = createLaneStops()
  let stopLanePolling: (() => void) | null = null
  let lastLoopCheckpoint: LoopCheckpoint | null = null

  // The endpoints probe_url actually fetched this turn, so write_widget can call
  // out any ctx.data.http() URL the code ships UNVERIFIED (once per turn).
  const probedUrls: string[] = []
  let probeWarned = false
  // The tree this turn edits, seeded from the version the client sent — the same tree
  // the BYOK executor seeds from `previousFiles` and the sweep reads from user_docs, so
  // what the model's tools see never depends on which executor runs the turn. A legacy
  // widget seeds as one index.js, so there is no second shape here either.
  const draft = createRepoDraft(versionFiles({ code: body.previousCode ?? '', files: body.previousFiles }))
  // The front door: a sentence at once and, on a widget with no code yet, maybe a team.
  const plannerOn = isChat && buildPlannerEnabled()
  const turnStartFiles = draft.snapshot()
  const greenfield = isGreenfieldTree(turnStartFiles)
  /** The verifier's dry run, in the tab streaming this build. No tab, no check: a detached
   *  build finishes exactly as it would without it. */
  let tabAttached = () => false
  const checkDraftInTab = async (): Promise<string[]> => {
    if (!jobDb || !jobId || !tabAttached()) return []
    const db = jobDb as unknown as BrowserToolDb
    const id = jobId
    return parkInTurn(async () => {
      const ask: PendingBrowserTool = { toolUseId: `check-${crypto.randomUUID()}`, name: 'check_draft', input: {}, askedAt: Date.now() }
      emitBrowserTool(ask)
      return decodeFindings(await waitForBrowserTool(db, id, ask, { signal: ac.signal, timeoutMs: DRAFT_CHECK_TIMEOUT_MS + 2_000 }))
    })
  }

  const executeTool = async (name: string, input: Record<string, unknown>, ctx?: ToolCallContext): Promise<string | ToolExecution> => {
    if (isRepoTool(name)) {
      const before = draft.revision
      // A subagent lane reads in its own scope (its own re-read de-dup and budget).
      const result = draft.apply(name, input, ctx?.agent)
      const execution = (content: string): ToolExecution => ({
        content,
        ok: draft.lastOk,
        ...(draft.lastChange ? { meta: changeMeta(draft.lastChange) } : {})
      })
      if (draft.revision !== before) {
        // The entry module is what the stream and the committed version carry; a change
        // to any file re-derives it, so the UI never shows a stale head.
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
        emitWidgetCode(capturedCode, capturedFiles)
      }
      // Same unprobed-endpoint nudge the whole-module tool gave, now across the tree —
      // but only on a WRITE. Appending "Widget saved… write_widget again" to a read_file
      // told the model a read had saved the widget and steered it to the alias.
      if (draft.revision === before) return execution(result)
      const unprobed = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
      const warn = unprobedTreeWarning(unprobed, probeWarned)
      if (!warn) return execution(result)
      probeWarned = true
      return execution(`${result}\n\n${warn}`)
    }
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        // Deprecated alias: writing the whole module means writing the entry file. The
        // TREE goes on the wire, not the bare module — a lib the model wrote with
        // write_file earlier in this turn was otherwise dropped by the client's commit.
        const before = draft.revision
        const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
        // The draft REFUSES an oversized module (per-file or whole-tree cap). Answering
        // "Widget saved" to a write that did not happen made the model move on while the
        // wire still carried the refused module — which the client then committed, so the
        // cap was enforced everywhere except where it mattered.
        if (draft.revision === before) return refusal
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
        emitWidgetCode(capturedCode, capturedFiles)
      }
      const unprobed = unprobedHttpUrls(code, probedUrls)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    if (name === 'probe_url') {
      // Endpoint verification: same fetch path (and same SSRF rules) as the runtime
      // ctx.data.http() proxy, so what the model verified is what the widget gets.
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
    if (name === 'run_js') {
      if (!jobDb || !jobId) return BROWSER_TOOL_TIMEOUT_RESULT
      // The structural slice waitForBrowserTool needs: checking the whole generated
      // client against it overflows the type checker (TS2589).
      const db = jobDb as unknown as BrowserToolDb
      const id = jobId
      return parkInTurn(() => {
        const ask: PendingBrowserTool = {
          toolUseId: ctx?.toolUseId ?? `run-${Date.now().toString(36)}`,
          name: 'run_js',
          input,
          askedAt: Date.now()
        }
        emitBrowserTool(ask)
        return waitForBrowserTool(db, id, ask, { signal: ac.signal })
      })
    }
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }

  /** This slice's resumable state for the job payload (see BuildCheckpoint). */
  function routeCheckpoint(loop: LoopCheckpoint | null, extra: Partial<BuildCheckpoint> = {}): BuildCheckpoint {
    return makeBuildCheckpoint({
      loop,
      files: capturedFiles,
      events: recorder.events(),
      usage,
      thinking: capturedThinking,
      outChars,
      startedAt: requestStartedAt,
      slices: 0,
      idle: 0,
      probedUrls,
      probeWarned,
      ...(capturedApiSpec ? { apiSpec: capturedApiSpec } : {}),
      ...extra
    })
  }

  /** A loop state for a turn with no completed round — the history alone, plus `note`. */
  function freshLoop(note: string): LoopCheckpoint {
    return freshLoopCheckpoint(maxRounds, probedUrls, note, team)
  }

  /**
   * Everything this slice had when it FAILED, for the row: the loop as of its last completed
   * round, the files AS THEY ARE NOW (a step that failed half-way still wrote what it wrote),
   * the whole timeline with the error on it. A retry, and the chat's Retry, continue from it.
   */
  function failureCheckpoint(err: unknown): BuildCheckpoint {
    const message = (err instanceof Error ? err.message : String(err)) || 'the build failed'
    recorder.error(undefined, message)
    const note = resumeNoteFor('failed', capturedFiles, 0, message)
    const loop = lastLoopCheckpoint ? { ...lastLoopCheckpoint, note } : freshLoop(note)
    return routeCheckpoint(loop, { slices: 1, events: recorder.settle(), failure: { message: message.slice(0, 500), at: Date.now() } })
  }

  /**
   * The checkpoint a slice that ended WITHOUT finishing hands over, or null when `err` is a
   * real failure. A clean yield (clock / credit hold) carries the loop's own checkpoint; a
   * cut-off mid-round (the backstop, a dropped client, an output-capped write) resumes from
   * the last completed round, told what happened.
   */
  function handOverCheckpoint(err: unknown, cause: 'error' | 'disconnect'): BuildCheckpoint | null {
    if (err instanceof LoopYield) return routeCheckpoint(err.checkpoint, { slices: 1, cuts: 0 })
    const truncated = err instanceof CodegenOutputTruncatedError
    if (cause === 'error' && !timedOut && !truncated) return null
    // Never a failure: a step cut off here resumes, and escalates if it keeps happening
    // (see ESCALATE_AFTER_IDLE_SLICES). A dropped client is not the step's fault.
    const idle = cause === 'disconnect' || lastLoopCheckpoint ? 0 : 1
    const cuts = cause === 'disconnect' ? 0 : 1
    const note = resumeNoteFor(truncated ? 'truncated' : 'cut', capturedFiles, Math.max(idle, cuts))
    const loop = lastLoopCheckpoint ? { ...lastLoopCheckpoint, note } : freshLoop(note)
    return routeCheckpoint(loop, { slices: 1, idle, cuts, events: checkpoints?.latest()?.events ?? recorder.events() })
  }

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  // Abort the Anthropic call when the consumer goes away (ReadableStream.cancel,
  // fired on browser disconnect) or after an overall timeout, so an abandoned or
  // stalled generation can't keep burning tokens with no reader — UNLESS cancel()
  // chooses to detach instead (see below), in which case the loop keeps running.
  const ac = new AbortController()
  let cancelled = false
  const requestStartedAt = Date.now()
  const timer = createTurnTimer(requestStartedAt)
  let timedOut = false
  // An attached slice has no platform wall clock while the client is connected: a long
  // ROUND runs to its end; only a STALLED one (no stream activity for WIDGET_BUILD_STALL_MS)
  // or a runaway past WIDGET_BUILD_ATTACHED_MAX_MS is cut — and either hands over.
  const timeout = setTimeout(() => { timedOut = true; ac.abort() }, WIDGET_BUILD_ATTACHED_MAX_MS)
  const stall = createStallWatch(isChat ? widgetBuildStallMs() : 0, () => { timedOut = true; ac.abort() })
  const alive = () => stall.touch()

  // Accumulated across the whole tool loop (all turns) — settled once at the end.
  // Hoisted so the cancel() disconnect path can settle the partial spend too.
  let usage = zeroUsage()
  let outChars = 0
  let sliceBudget: ReturnType<typeof createSliceBudget> | null = null

  // The in-flight generation's promise, hoisted so cancel() can await the SAME call to
  // completion (detach path) instead of starting a second one. Whichever of start()'s
  // tail or cancel()'s handling reaches a terminal state FIRST claims settlement via
  // claimSettle() — the other becomes a no-op, so the credit gate is never settled
  // twice with different numbers and the job is never finished/requeued twice.
  let loopPromise: Promise<string> | null = null
  let settled = false
  function claimSettle(): boolean {
    if (settled) return false
    settled = true
    return true
  }

  const encoder = new TextEncoder()
  const creditGateOpts = {
    model: billingModel,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars + system.length),
    // A chat slice's share of rounds (CHAT_SLICE_ROUNDS — a slice that spends its hold hands
    // over and the next one reserves again), +1 for the verifier's automatic repair round,
    // + SUBAGENT_ROUND_BUDGET for the research/review agents (chat only — one-shot cannot
    // delegate).
    rounds: isChat ? CHAT_SLICE_ROUNDS + 1 + SUBAGENT_ROUND_BUDGET : maxRounds + 1,
    kind: 'widget' as const,
    route: '/api/widgets/generate',
    // A team (planned, or a Turbo turn's) spends many requests' worth of output in this one hold.
    ...(isChat && teamReserveOutputTokens(team, plannerOn && greenfield) > 0
      ? { extraOutputTokens: teamReserveOutputTokens(team, plannerOn && greenfield) }
      : {}),
    // A hold too small to buy both the reasoning and an answer is refused with a 402, so
    // the client shows the top-up prompt instead of a turn that thinks and goes silent.
    minOutputTokens: codegenMinOutputTokens(model, thinkingOn),
    // An attached slice can run well past the default 5-minute hold; an expired hold
    // settles nothing (see buildHoldTtlSeconds).
    ttlSeconds: buildHoldTtlSeconds(WIDGET_BUILD_ATTACHED_MAX_MS),
    ...(activityWidgetId ? { activity: { widgetId: activityWidgetId, kind: 'build', event } } : {})
  }
  return new ReadableStream({
    async start(controller) {
      // write_widget's module source rides back as a `widget` activity record; the
      // client turns it into a new version. Available only now that the stream is open.
      // Guarded: once cancelled the controller may be torn down, but the tool loop —
      // now possibly running detached — must keep calling this harmlessly.
      tabAttached = () => !cancelled
      emitBrowserTool = (ask) => {
        if (cancelled) return
        controller.enqueue(encoder.encode(encodeActivity({ t: 'browser-tool', jobId: jobId ?? '', toolUseId: ask.toolUseId, name: ask.name, input: ask.input })))
      }
      emitWidgetCode = (code, files) => {
        if (cancelled) return
        // Only carry `files` once the widget actually has a tree: a single-file widget
        // puts nothing new on the wire and takes the pre-repo path on the client.
        const record = files && files.length > 1
          ? { t: 'widget' as const, code, files }
          : { t: 'widget' as const, code }
        controller.enqueue(encoder.encode(encodeActivity(record)))
      }
      // KEEPALIVE: a slice may run longer than the browser's stall window; a live stream
      // must never go quiet that long (see BUILD_STREAM_KEEPALIVE_MS).
      const keepalive = isChat
        ? setInterval(() => {
            if (cancelled) return
            try { controller.enqueue(encoder.encode(encodeActivity({ t: 'ping' }))) } catch { /* closed */ }
          }, BUILD_STREAM_KEEPALIVE_MS)
        : null
      try {
        // Flush headers NOW — before any ledger/DB await — so the client's open
        // deadline settles. A phase ping is enough: stallGuarded resets on every
        // byte, and the real thinking phase that follows re-emits the same marker.
        if (!cancelled) {
          controller.enqueue(encoder.encode(encodeActivity({ t: 'phase', phase: 'thinking' })))
        }

        // A collaborator's turn on someone else's live screen bills THE OWNER,
        // within the budget that owner set. Resolved server-side (the client's
        // claim about which session it is in decides nothing) and BEFORE the job
        // row, so the rescue path is stamped with the same payer the live run
        // uses — and so a view-only sender is refused before anything is created.
        collabPayer = await resolveCollabPayer(event, userId, body.collabSessionId)

        // Job row BEFORE the credit reserve: a disconnect during reserve still leaves
        // something for the sweep to rescue. Best-effort (null on insert failure).
        if (jobDb && widgetId) {
          const jobPayload: WidgetBuildPayload = {
            messages: body.messages ?? [],
            docIndex: body.docIndex,
            fast: body.fast,
            deep: body.deep,
            webSearch: body.webSearch,
            model,
            speed,
            ...(team ? { team } : {}),
            label,
            turnId,
            userText: typeof body.userText === 'string' ? body.userText.slice(0, 8000) : undefined,
            ...(body.plan === true ? { plan: true } : {}),
            ...(fromApp ? { app: true } : {}),
            ...(Array.isArray(body.mentionedFiles) && body.mentionedFiles.length ? { mentionedFiles: body.mentionedFiles } : {})
          }
          jobId = await createBuildJob(jobDb, {
            userId,
            widgetId,
            turnId,
            payerId: collabPayer?.payerId ?? null,
            collabSessionId: collabPayer?.sessionId ?? null,
            payload: jobPayload
          })
          if (jobId) {
            checkpoints = createCheckpointWriter(jobDb, jobId, jobPayload)
            // The lease is short and renewed while this request is alive: a slice runs
            // for minutes, and a worker that dies must be rescued in minutes, not after it.
            if (!cancelled) {
              stopHeartbeat = startLeaseHeartbeat(jobDb, jobId)
              stopLanePolling = pollLaneStops(jobDb, { runKind: 'build', runId: jobId }, (laneId) => laneStops.stop(laneId))
            }
          }
        }
        if (cancelled) {
          // cancel() ran while we were inserting and may not have seen jobId yet —
          // hand the row on ourselves, PARKED (nothing ran yet, so the claim re-runs the turn
          // from its start — and old sweep code never sees it; see PARKED_PHASES).
          if (jobDb && jobId) {
            const db = jobDb
            const id = jobId
            event.waitUntil?.(requeueContinuation(db, id).then((parked) => (parked ? undefined : requeueJob(db, id))))
          }
          return
        }
        if (jobDb && jobId) {
          const db = jobDb
          const id = jobId
          pump = createProgressPump({ events: () => recorder.events(), push: (p) => pushProgress(db, id, p), timings: () => timer.snapshot() })
        }

        // Reserve credits before spending the operator's key. The tool loop can take
        // up to maxRounds turns, so size the input reserve from the payload and count
        // that many rounds. Caps the output budget to what the user can afford.
        gate = collabPayer
          ? await openCreditGateForUser(collabPayer.payerId, creditGateOpts)
          : await openCreditGate(event, creditGateOpts)
        sliceBudget = createSliceBudget({ startedAt: requestStartedAt, granted: gate.granted, model: billingModel })
        if (cancelled) {
          // Hold opened as the client left — settle it; cancel() already claimed the
          // job outcome (and could not finish a gate it had not seen).
          await settleGate(usage, outChars)
          return
        }

        // Stream live token-by-token. One-shot: with no docs a single turn; with docs
        // the loop may take silent tool turns first, then stream the final code. Chat:
        // the model reads docs / calls write_widget, then confirms in natural language.
        // A turn-reset marker separates turns as a safety net.
        //
        // Hoisted into `loopPromise` (not just awaited inline) so cancel()'s detach
        // path can await this SAME call to completion instead of starting a second one
        // — and every enqueue below is guarded so the loop surviving past cancel() (the
        // whole point of detaching) never throws trying to write to a torn-down stream.
        loopPromise = runWidgetToolLoop({
          requireDesign: greenfield,
          client: client as never,
          model,
          speed,
          team,
          maxTokens: gate.cappedMaxTokens,
          // Fast toggle skips extended thinking; deep toggle raises output effort.
          thinking: !body.fast,
          effort: buildEffortOverride(buildTurnEffort(body)),
          timer,
          planner: plannerOn
            ? { userText: typeof body.userText === 'string' ? body.userText : '', files: draft.snapshot(), greenfield, billingModel }
            : undefined,
          onAck: (delta) => {
            alive()
            recorder.ack(delta)
            pump?.note(false)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'ack', d: delta })))
          },
          onPlan: (plan) => {
            alive()
            recorder.plan(plan)
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'plan', plan })))
          },
          // Offered on every chat turn. Who saves the spec depends on who commits the turn:
          // the tab, told on the wire, or a server-finished turn, which keeps it here.
          onApiSpec: isChat
            ? (spec) => {
                capturedApiSpec = spec
                if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'api-spec', spec })))
              }
            : undefined,
          // Web search is chat-only and gated behind the composer toggle.
          serverTools: isChat && body.webSearch ? [WEB_SEARCH_TOOL] : undefined,
          system,
          userContent,
          history: isChat ? (chooseEngine(appCloudflareEnv(event)) === 'off' ? withBackendsOffNote(body.messages ?? []) : body.messages) : undefined,
          tools: isChat ? WIDGET_CHAT_TOOLS : widgetGenerationTools(hasDocs),
          maxRounds,
          executeTool,
          // The verifier: lints the written module and probes its unverified
          // endpoints concurrently with the model's prose round, then spends one
          // automatic in-turn repair round on anything real it found. Chat-only —
          // one-shot mode has no write_widget and runs its own client-side repair.
          // No provider list survives to the server (cards ride inside message
          // text), so the lint runs provider-less; BYOK lints provider-aware.
          verify: isChat
            ? {
                lint: buildVerifierLint(),
                snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null),
                maxRepairRounds: BUILD_MAX_REPAIR_ROUNDS,
                preflight: (files) => preflightBackend({ files, env: appCloudflareEnv(event), runId: jobId ?? turnId ?? requestStartedAt.toString(36) }),
                baseline: turnStartFiles,
                dryRun: checkDraftInTab
              }
            : undefined,
          // Plan mode: the loop refuses the write tools; the turn's prompt said what to do
          // instead. Delegation is armed with the turn's hard deadline so no subagent can
          // run the turn into the route timeout.
          plan: isChat && body.plan === true,
          agents: isChat
            ? { deadlineAt: requestStartedAt + WIDGET_BUILD_ATTACHED_MAX_MS, outputLeft: () => sliceBudget?.outputLeft() ?? Number.POSITIVE_INFINITY, stopSignal: (laneId: string) => laneStops.signalFor(laneId) }
            : undefined,
          // Durable slicing — only with a job to carry the turn to its next slice.
          slice: isChat && checkpoints
            ? {
                onCheckpoint: (loop) => {
                  lastLoopCheckpoint = loop
                  checkpoints?.save(routeCheckpoint(loop))
                },
                shouldYield: () => sliceBudget?.shouldYield() ?? false
              }
            : undefined,
          onAgent: (ev) => {
            alive()
            recorder.agent(ev)
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'agent', ...ev })))
          },
          // A subagent's own live log (prose, reasoning, the file it opened) — its card.
          onAgentLog: (ev) => {
            alive()
            recorder.agentLog(ev)
            pump?.note(ev.kind === 'write' || ev.kind === 'boundary')
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'agent-log', ...ev })))
          },
          onPlot: (spec) => {
            alive()
            recorder.plot(spec)
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'plot', spec })))
          },
          onTodo: (items) => {
            alive()
            recorder.todo(items)
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'todo', items })))
          },
          signal: ac.signal,
          onActivity: alive,
          onTurnBoundary: () => {
            alive()
            recorder.textBoundary()
            pump?.note(false)
            if (!cancelled) controller.enqueue(encoder.encode(TURN_RESET))
          },
          onDelta: (delta) => {
            alive()
            outChars += delta.length
            recorder.text(delta)
            pump?.note(false)
            if (!cancelled) controller.enqueue(encoder.encode(delta))
          },
          // Interleave structured activity records so the browser can render a live
          // "what it's doing" feed (thinking / reading docs / writing). The client
          // strips these before the code text is parsed (see codegen/activity.ts).
          onThinking: (delta) => {
            alive()
            capturedThinking += delta
            recorder.thinking(delta)
            pump?.note(false)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'thinking', d: delta })))
          },
          onPhase: (p) => { alive(); if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'phase', phase: p }))) },
          onToolStart: ({ id, name, input, agent }) => {
            alive()
            // The activity record's `input` is the human-facing label (the doc path for
            // get_venue_doc, the probed URL for probe_url) — kept for older clients;
            // `args` is the bounded structured input the transcript row renders.
            // (`toolLabel`, not `label` — the ledger label lives in this closure too, and
            // shadowing it here left a future edit one variable away from billing a doc path.)
            const toolLabel = toolInputLabel(input)
            recorder.toolStart({ id, name, input, agent })
            pump?.note(true)
            if (!cancelled) {
              controller.enqueue(encoder.encode(encodeActivity({
                t: 'tool', name, input: toolLabel, ...(id ? { id } : {}), args: boundToolInput(name, input), ...(agent ? { agent } : {})
              })))
            }
          },
          onToolEnd: ({ id, name, input, ok, result, meta, ms, agent }) => {
            alive()
            const toolLabel = toolInputLabel(input)
            recorder.toolEnd({ id, name, input, ok, result, meta, ms, agent })
            pump?.note(true)
            if (!cancelled) {
              controller.enqueue(encoder.encode(encodeActivity({
                t: 'tool',
                name,
                input: toolLabel,
                done: true,
                ...(id ? { id } : {}),
                args: boundToolInput(name, input),
                ok,
                ms,
                result: result.length > TOOL_RESULT_WIRE_CHARS ? `${result.slice(0, TOOL_RESULT_WIRE_CHARS)}…` : result,
                ...(meta ? { meta } : {}),
                ...(agent ? { agent } : {})
              })))
            }
          },
          onSearchStart: ({ toolUseId, query, agent }) => {
            alive()
            recorder.searchStart({ id: toolUseId, query, agent })
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'search', id: toolUseId, query, ...(agent ? { agent } : {}) })))
          },
          onSearchResult: ({ toolUseId, results, error, agent }) => {
            alive()
            recorder.searchEnd({ id: toolUseId, results, error, agent })
            pump?.note(true)
            if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'search', id: toolUseId, done: true, results, error, ...(agent ? { agent } : {}) })))
          },
          // A patch, never a snapshot: forwarding the whole module per chunk made
          // this enqueue O(module²) bytes and was what stalled large builds.
          onWidgetCodeDelta: (patch) => {
            alive()
            if (cancelled) return
            const record = 'replace' in patch
              ? ({ t: 'widget-delta', code: patch.replace, ...(patch.path ? { path: patch.path } : {}) } as const)
              : ({ t: 'widget-append', d: patch.append } as const)
            controller.enqueue(encoder.encode(encodeActivity(record)))
          },
          onUsage: (u, info) => {
            alive()
            usage = addUsage(usage, u)
            sliceBudget?.note(u)
            recorder.usage(u, info)
            pump?.note(true)
            if (!cancelled) {
              controller.enqueue(encoder.encode(encodeActivity({
                t: 'usage', round: info.round, ...(info.agent ? { agent: info.agent } : {}),
                input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens
              })))
            }
          }
        })
        await loopPromise
        // cancel() already claimed this generation's outcome (a detach is in flight,
        // or a non-detach cancel already settled it) — nothing left to do here.
        if (!claimSettle()) return
        // One last checkpoint of the SETTLED timeline (another device keeps showing it
        // until the client's commit lands and acks the job), then no more writes.
        if (pump) { recorder.settle(); await pump.flush(); pump.stop() }

        // Settle the real usage BEFORE closing the stream so the Worker stays alive
        // through the ledger write (post-close async work can be dropped on Workers).
        await gate!.finish({ usage, outChars, label })
        reportTurnTimings(jobId, timer.snapshot())
        if (!cancelled) controller.enqueue(encoder.encode(encodeActivity({ t: 'timing', timings: timer.snapshot() })))
        // Attached completion. The job is deliberately NOT marked 'done' here: at this
        // moment the only copy of the result is still in the browser (the client commits
        // the version + chat turn afterwards, behind its outbox debounce). Marking 'done'
        // now opened a window in which a finished build existed nowhere durable AND the
        // sweep would never rescue it, because the sweep only scans queued / expired-running.
        //
        // Instead the lease is left to run. Either the client acks (it calls
        // /api/widgets/ack once the version is committed → 'done'), or the lease expires and
        // the sweep re-runs the turn — which is now safe, because persistBuildResult
        // recognizes an already-recorded turn by its turnId and appends nothing.
        // "Done" therefore means "somebody durably has this", not "the bytes left the Worker".
        // Total spend (all turns) rides at the end of the stream behind the usage
        // marker — the client transport strips it and records the accounting event.
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        // Clean end-of-stream marker. Its absence is what lets the client tell a
        // finished turn from a connection that died before the model said anything.
        closeAiTextStream(controller)
      } catch (err) {
        if (!claimSettle()) return
        // On a client-disconnect cancel the stream is already torn down (cancel()
        // settles); only settle + surface here for a yield / timeout / upstream / credit failure.
        if (!cancelled) {
          await settleGate(usage, outChars)
          // DURABLE SLICING. A slice that did its share (clock, credit hold), or was cut off
          // mid-round by its own backstop or an output-capped write, is NOT a failed build:
          // the turn goes on in its next slice from the checkpoint. The stream ends with a
          // `continue` record and no outcome — the client follows the job (and drives the
          // next slice itself), instead of committing this slice's partial work.
          const handOver = jobDb && jobId && checkpoints ? handOverCheckpoint(err, 'error') : null
          // A TRANSIENT upstream failure (overloaded, rate-limited, a 5xx the SDK's own retries
          // did not clear) deep into a build is not the end of it either: everything so far is
          // saved and the turn is retried from there — an attempt, so MAX_ATTEMPTS bounds it.
          const retryLater = !handOver && jobDb && jobId && checkpoints && isTransientUpstream(err) ? failureCheckpoint(err) : null
          const parkWith = handOver ?? retryLater
          if (parkWith && jobDb && jobId && checkpoints) {
            checkpoints.save(parkWith)
            const saved = await checkpoints.flush()
            if (pump) { await pump.flush(); pump.stop() }
            stopHeartbeat?.()
            stopLanePolling?.()
            // A clean hand-over continues for free; a retry — or a hand-over whose checkpoint
            // did not land, which would otherwise redo everything since the last one that did,
            // forever — counts as an attempt.
            const handed = handOver && saved ? await requeueContinuation(jobDb, jobId, { progressed: !!lastLoopCheckpoint }) : await parkForRetry(jobDb, jobId)
            if (handed) controller.enqueue(encoder.encode(encodeActivity({ t: 'continue', jobId, slice: 2 })))
            try { controller.close() } catch { /* the consumer already went away */ }
            return
          }
          pump?.stop()
          // A credit-gate 402 is terminal for this attempt (retrying won't help until the
          // balance changes) — mark it error, don't requeue. So is any other real failure.
          // But NOTHING it did is thrown away: the row keeps a checkpoint of all of it (the
          // completed rounds, the files as they stand, the timeline with the error), which
          // the chat's Retry continues from. The watching tab records the failed turn itself.
          if (jobDb && jobId) {
            if (checkpoints) {
              checkpoints.save(failureCheckpoint(err))
              await checkpoints.flush()
            }
            await markJobError(jobDb, jobId, err instanceof Error ? err.message : String(err))
          }
          // Say what went wrong ON THE WIRE, then close cleanly. controller.error()
          // here reported nothing at all: the status was long since sent as 200 and
          // the browser only saw the body stop, which it could not distinguish from a
          // successful empty reply. Credit-gate 402/401 land here too now that reserve
          // runs after headers — aiErrorFrame maps the H3 shape into the same frame.
          failAiTextStream(controller, err, '/api/widgets/generate')
        } else {
          pump?.stop()
        }
      } finally {
        clearTimeout(timeout)
        stall.stop()
        if (keepalive) clearInterval(keepalive)
        stopHeartbeat?.()
        stopLanePolling?.()
      }
    },
    cancel() {
      cancelled = true
      // start()'s tail already resolved this generation (a natural close raced a late
      // or spurious cancel) — nothing left to abort, settle or requeue.
      if (!claimSettle()) return

      // The consumer went away. This handler is shared by THREE different events — the
      // user pressing Stop, the tab closing, and the network dying — and the stream
      // cannot tell them apart.
      //
      // DETACH-ON-DISCONNECT: when the generation is already close to done (within
      // DETACH_MAX_REMAINING_MS of its own timeout budget) and there is a durable job
      // to persist into, don't abort — let the SAME in-flight call (loopPromise) finish
      // and persist here, inside waitUntil's ~30s extension, instead of throwing the
      // work away and waiting up to a minute for the widgets:build sweep to redo it
      // from scratch. Any earlier disconnect still falls back to the unchanged
      // abort+requeue path below — checkpointing an early disconnect's partial
      // progress would need a materially bigger change than this one.
      const remainingMs = WIDGET_BUILD_ATTACHED_MAX_MS - (Date.now() - requestStartedAt)
      const detachEligible =
        !!(jobDb && jobId && widgetId && loopPromise && gate) &&
        remainingMs <= DETACH_MAX_REMAINING_MS &&
        readBoolEnvDefault(event, 'NEXOW_DETACH_WIDGET_BUILD', true)

      if (!detachEligible) {
        clearTimeout(timeout)
        stall.stop()
        ac.abort()
        // The sweep (or nobody) owns the row from here: no checkpoint from this attempt
        // may land on top of what it writes.
        pump?.stop()
        // Requeueing unconditionally meant a Stop re-ran the turn detached, re-charged
        // the gate, and resurrected a turn the client had already retracted from the
        // thread. So: settle whatever was spent (finish is idempotent and never
        // throws), then requeue ONLY if the user did not cancel on purpose.
        //
        // requeueJob also filters on cancelled_at, so a Stop landing between this read
        // and the update still wins; the read just avoids the pointless round trip.
        // waitUntil keeps the Worker alive for the writes.
        // gate may still be null if the client left during createBuildJob / reserve —
        // start() finishes a late-arriving hold itself when it sees cancelled.
        stopHeartbeat?.()
        stopLanePolling?.()
        const p = Promise.resolve(settleGate(usage, outChars)).then(async () => {
          if (!jobDb || !jobId) return
          if (await jobWasCancelled(jobDb, jobId)) return
          // ALWAYS a parked hand-over, progress or not: the next slice resumes from whatever
          // completed (from the start of the turn if nothing did). A dropped connection is not
          // a failed attempt — and a plain 'queued' row would be fair game for any sweep still
          // running pre-slicing code against this database (see PARKED_PHASES).
          if (checkpoints) {
            const cp = handOverCheckpoint(null, 'disconnect')
            if (cp) {
              checkpoints.save(cp)
              // A checkpoint that did not land must not be handed over as if it had (the next
              // slice would redo everything since the last one that did): a counted retry.
              const saved = await checkpoints.flush()
              if (await (saved ? requeueContinuation(jobDb, jobId) : parkForRetry(jobDb, jobId))) return
            }
          }
          await requeueJob(jobDb, jobId)
        })
        event.waitUntil?.(p)
        return
      }

      const openGate = gate!
      const p = (async () => {
        if (await jobWasCancelled(jobDb!, jobId!)) {
          // A deliberate Stop: the client already told the server to cancel this turn
          // before this disconnect fired. Honor it — don't keep spending on a turn the
          // user retracted, detach-eligible or not.
          clearTimeout(timeout)
          stall.stop()
          ac.abort()
          pump?.stop()
          await openGate.finish({ usage, outChars, label })
          return
        }
        // Deliberately leave `ac`/`timeout` armed exactly as they are: the loop is
        // guaranteed to settle — success, or a forced-abort rejection once the
        // ORIGINAL timeout fires — within `remainingMs`, which by construction is at
        // most DETACH_MAX_REMAINING_MS, comfortably inside waitUntil's extension.
        try {
          const text = await loopPromise!
          const events = recorder.settle()
          if (pump) { await pump.flush(); pump.stop() }
          await finishGenerationResult(
            jobDb!,
            openGate,
            { id: jobId!, user_id: openGate.userId, widget_id: widgetId!, turn_id: turnId },
            {
              label,
              userText: (body.userText ?? '').trim(),
              // The usage event prices by this id — a Turbo turn records its fast rate.
              model: billingModel,
              turnId,
              text,
              code: capturedCode,
              files: capturedFiles,
              apiSpec: capturedApiSpec,
              env: appCloudflareEnv(event),
              thinking: capturedThinking,
              actions: recorder.actions(),
              events,
              usage,
              outChars,
              durationMs: Date.now() - requestStartedAt
            }
          )
        } catch (err) {
          pump?.stop()
          // finishGenerationResult already settles the gate on ITS OWN failure path
          // (an empty result, or a persist/markDone failure) — this branch is for a
          // rejection from the loop itself (the fallback timeout firing, an upstream
          // error) reaching here instead, which never got a chance to settle.
          await openGate.finish({ usage, outChars, label })
          // Whatever stopped it, the turn resumes from its last completed round.
          const cp = checkpoints ? handOverCheckpoint(err, 'disconnect') : null
          if (cp && checkpoints) {
            checkpoints.save(cp)
            const saved = await checkpoints.flush()
            if (!(await (saved ? requeueContinuation(jobDb!, jobId!) : parkForRetry(jobDb!, jobId!)))) await requeueJob(jobDb!, jobId!)
          } else if (!(await requeueContinuation(jobDb!, jobId!))) {
            await requeueJob(jobDb!, jobId!)
          }
          console.error('[widget-build] detached finish failed — handed to the next slice', jobId, err)
        } finally {
          clearTimeout(timeout)
          stall.stop()
        }
      })()
      event.waitUntil?.(p)
    }
  })
})
