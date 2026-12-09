// The codegen transport shared by useWidgetAI and useLinkAI. It hides the one
// thing that differs between the two AI modes (see useApiKey):
//
//   - private:   talk to the provider (Anthropic, DeepSeek, xAI, OpenRouter) directly
//                from the browser with the user's own key. It never touches our server.
//   - platform:  POST to the existing Nitro proxy route, which streams back the
//                model output from Nexow's account (OpenRouter), metered in credits.
//
// Both branches converge on the same contract: stream text deltas to `onText`
// (with the full buffer so far) and resolve with the final raw text.

import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import { NAME_AND_ICON_MAX_TOKENS, NAME_AND_ICON_SYSTEM_PROMPT, TITLE_MODEL, TITLE_REQUEST_OPTIONS, parseIconFromReply, parseNameAndIcon, titleFromPrompt } from '~/codegen/titleContract'
import type { WidgetIconPending } from '~/widgets/iconChoice'
import {
  runWidgetToolLoop,
  type ChatTurn,
  type LoopCheckpoint,
  type ToolDef,
  type ServerToolSpec,
  type WidgetSearchResult,
  type WidgetToolLoopOptions
} from '~/codegen/widgetToolLoop'
import { drainActivity, type ActivityEvent, type ActivityLoopPhase, type AgentActivity, type AgentLogActivity, type PlanActivity } from '~/codegen/activity'
import type { TurnTimings } from '~/codegen/turnTimings'
import type { TeamMode } from '~/codegen/teamMode'
import type { ToolCallContext, ToolExecution, WidgetTodoItem, WidgetToolMeta } from '~/codegen/turnEvents'
import { AI_STREAM_OPEN_MS, deadlineSignal, stallGuarded } from '~/codegen/streamWatchdog'
import { cachedSystem, isAlwaysThinkingModel, normalizeEffort, normalizeThinking } from '~/codegen/config'
import { WIDGET_SUMMARY_MAX_TOKENS, WIDGET_SUMMARY_SYSTEM } from '~/codegen/widgetSummary'
import {
  USAGE_MARKER,
  coerceUsage,
  splitUsageTrailer,
  totalTokens,
  usageFromMessage,
  type TokenUsage
} from '~/codegen/usage'
import { recordUsage } from '~/composables/account/useUsage'
import { useCredits } from '~/composables/account/useCredits'
import {
  AiStreamInterruptedError,
  AuthRequiredError,
  BuildContinuesError,
  InsufficientCreditsError,
  aiErrorFromFrame,
  aiTransportError
} from '~/codegen/credits'
import type { BrowserToolAsk, PlotSpec } from '~/codegen/replTool'

// Turn-reset marker the platform proxy emits between assistant turns of a tool
// loop: only text after the last one (the final, code-bearing turn) is kept. In
// practice tool turns are silent so it never fires; it's a safety net. Harmless
// when absent (single-turn responses never contain it).
const TURN_RESET = '\f'

export interface StreamOptions {
  /** Direct-mode request (private). */
  model: string
  system: string
  /** The single user message content built client-side from the contract helpers.
   *  Ignored when `history` is supplied (chat mode). */
  userContent: string
  /** Full prior conversation (chat mode). When set, the private tool loop is seeded
   *  with it instead of `userContent`; platform mode carries it inside `body`. A turn
   *  with attachments carries content blocks rather than a plain string. */
  history?: ChatTurn[]
  maxTokens: number
  thinking?: boolean
  /** Anthropic output effort (output_config.effort) — 'high' for deep-think. */
  effort?: 'low' | 'medium' | 'high' | 'max' | 'xhigh'
  /** 'fast' runs the private tool loop at fast output speed (fast mode); platform mode
   *  carries it in `body` for the route. */
  speed?: 'fast'
  /** The Turbo button for the private tool loop (platform mode carries it in `body`). */
  team?: TeamMode
  /** Proxy-mode request (platform). */
  endpoint: string
  body: unknown
  /** Called with the full accumulated text each time more arrives. */
  onText: (full: string) => void
  /** Live activity, so the UI shows what the model is doing instead of a blank
   *  pause. Wired identically in both modes: direct SDK events (private) or decoded
   *  from the platform stream's activity records (see codegen/activity.ts). */
  onThinking?: (delta: string) => void
  onPhase?: (phase: ActivityLoopPhase) => void
  /** A tool call started / finished. `id` is the tool_use id (synthetic for the verifier's
   *  probes; absent on an older server's records); `agent` names the lane — 'verifier' or a
   *  subagent's run_agent id. The end carries whether it worked, what the model read (capped
   *  on the platform wire), structured meta for the transcript row, and its duration. In
   *  platform mode `input` is the bounded `args` the route sent, or `{ path: label }` from an
   *  older server. */
  onToolStart?: (info: { id?: string; name: string; input: Record<string, unknown>; agent?: string }) => void
  onToolEnd?: (info: {
    id?: string
    name: string
    input: Record<string, unknown>
    ok?: boolean
    result?: string
    meta?: WidgetToolMeta
    ms?: number
    agent?: string
  }) => void
  /** A concurrent build agent (the verifier, a subagent) changed state. Wired identically
   *  in both modes: loop callback (private) or decoded `agent` activity records. */
  onAgent?: (ev: AgentActivity) => void
  /** A subagent's live log line (its prose / reasoning / round boundary / file opened) —
   *  loop callback (private) or decoded `agent-log` records (platform). */
  onAgentLog?: (ev: AgentLogActivity) => void
  /** The builder's round cap for the tool loop (private mode; the platform route sets its own). */
  maxRounds?: number
  /** The model replaced its todo list (set_todos). */
  onTodo?: (items: WidgetTodoItem[]) => void
  /** The model drew a chart inline (plot_data) — see ~/codegen/replTool. */
  onPlot?: (spec: PlotSpec) => void
  /** The server-side loop needs THIS tab to run a run_js call (platform mode). */
  onBrowserTool?: (ask: BrowserToolAsk) => void
  /** One model round's usage, live, tagged with the subagent lane when it was a child's.
   *  `onUsage` keeps reporting the authoritative total (per round in private mode, once at
   *  the end of a platform stream) — this one feeds the live token counter. */
  onRoundUsage?: (usage: TokenUsage, info: { round: number; agent?: string }) => void
  /** A new assistant round began (TURN_RESET on the platform wire; the loop's boundary in
   *  private mode) — the transcript closes its open text block here. `onText` keeps its
   *  last-turn semantics regardless. */
  onTurnBoundary?: () => void
  /** The model declared the widget's HTTP API. Passing this is what arms the
   *  write_api_spec tool (see ~/codegen/apiSpecTool). Platform mode arms it server-side and
   *  this hears the `api-spec` record. */
  onApiSpec?: (spec: WidgetApiSpec) => void
  /** The front door (see turnPlanner). Private mode runs it in-browser, for Claude only;
   *  platform mode arms it server-side (this field never leaves the client). */
  planner?: NonNullable<WidgetToolLoopOptions['planner']>
  /** See WidgetToolLoopOptions.requireDesign (private mode; the server decides its own). */
  requireDesign?: boolean
  /** A delta of the front door's acknowledgement / a planned team was accepted. */
  onAck?: (delta: string) => void
  onPlan?: (plan: PlanActivity) => void
  /** Where the turn's time went (platform mode). */
  onTiming?: (timings: TurnTimings) => void
  /** The tool loop's verifier (see widgetToolLoop). Private mode runs it in-browser;
   *  platform mode wires its own server-side (this field never leaves the client). */
  /** See runWidgetToolLoop's `verify`: lint (tree-aware), repair budget, and the
   *  executor's draft snapshot that arms the verifier on any file-tool write. */
  verify?: WidgetToolLoopOptions['verify']
  /** A web_search server-tool call started (query known) / returned (results).
   *  Wired identically in both modes: SDK message content (private) or decoded from
   *  the platform stream's `search` activity records. */
  onSearchStart?: (info: { toolUseId: string; query?: string; agent?: string }) => void
  onSearchResult?: (info: { toolUseId: string; results: WidgetSearchResult[]; error?: string; agent?: string }) => void
  /** The chat's write_widget tool produced a complete module (chat mode). Fired in
   *  platform mode from the stream's `widget` activity record; in private mode the
   *  caller's `executeTool` captures the code directly, so this stays unused there. */
  onWidgetCode?: (code: string, files?: { path: string; code: string }[]) => void
  /** Incremental write_widget tool input as the model streams the module source
   *  (chat mode). Fires with the module SO FAR — both transports send patches on
   *  the wire (see WidgetCodePatch) and reassemble them here, so callers keep
   *  binding a snapshot straight to the code stage. `path` is the file being written
   *  (write_file), when known. */
  onWidgetCodeDelta?: (code: string, path?: string) => void
  /** Token-usage deltas as they become known: per turn in the private tool loop,
   *  once per single-turn request, once (the run's total) per platform stream.
   *  Callers accumulate with addUsage(). */
  onUsage?: (usage: TokenUsage) => void
  /** Retrieval tools. When present (and an executor is given), private mode runs a
   *  client-side tool loop; platform mode runs the same loop server-side. */
  tools?: ToolDef[]
  /** Anthropic server tools (web_search) — passed to the private tool loop; platform
   *  mode gets them from the request body server-side. */
  serverTools?: ServerToolSpec[]
  /** Resolves a tool call client-side (private mode only — platform reads docs on
   *  the server). */
  executeTool?: (name: string, input: Record<string, unknown>, ctx?: ToolCallContext) => Promise<string | ToolExecution>
  /** Plan mode (private loop; platform mode carries it in `body`): write tools refused. */
  plan?: boolean
  /** Arms run_agent in the private loop with the turn's hard deadline (epoch ms); platform
   *  mode arms it server-side. Absent = no delegation. */
  deadlineAt?: number
  /** The owner's per-lane Stop for the private loop's agents (see ~/crew/crewStops). */
  laneStopSignal?: (laneId: string) => AbortSignal | undefined
  /** Private loop only: checkpoint every completed round (`onCheckpoint`) and/or start from a
   *  saved one (`resume`) — how a failed BYOK turn's Retry continues instead of starting over.
   *  Platform mode checkpoints server-side; this field never leaves the client. */
  slice?: { resume?: LoopCheckpoint; onCheckpoint?: (cp: LoopCheckpoint) => void }
  /** Cancels the in-flight request across all three transport paths. */
  signal?: AbortSignal
  /** How long the platform stream may go SILENT before it is treated as a dead
   *  connection. Must exceed the route's own deadline, or the guard kills healthy runs
   *  — see streamWatchdog. Defaults to the 120s-route window; the widget builder passes
   *  the longer build window because its route runs to WIDGET_BUILD_TIMEOUT_MS. */
  stallMs?: number
}

export async function streamCompletion(opts: StreamOptions): Promise<string> {
  const { mode } = useApiKey()

  if (mode.value === 'private') {
    // A model on the user's own key (Connections → AI) — see useBuilderProvider.
    const builder = useBuilderProvider()
    await builder.whenProviderReady()
    if (!builder.privateReady.value) {
      // The sign-in / add-your-own-key gate. A plain Error here was painted as
      // "Couldn't reach the AI — check your connection", which is a different failure.
      throw new AuthRequiredError()
    }
    const client = await builder.createPrivateClient()

    // Tool-using path: run the SAME loop the platform proxy runs, but execute tool
    // calls in the browser (reads docs from the client glob). Key never leaves the
    // browser. onText receives the current turn's text live, reset at each turn
    // boundary so only the final, code-bearing turn shows.
    if (opts.tools?.length && opts.executeTool) {
      let turnBuf = ''
      // The loop emits code PATCHES (open / extend); callers want the module so far.
      let codeBuf = ''
      let codePath: string | undefined
      return runWidgetToolLoop({
        requireDesign: opts.requireDesign,
        client: client as never,
        model: opts.model,
        maxTokens: opts.maxTokens,
        thinking: opts.thinking,
        effort: opts.effort,
        speed: opts.speed,
        team: opts.team,
        serverTools: opts.serverTools,
        system: opts.system,
        userContent: opts.userContent,
        history: opts.history,
        tools: opts.tools,
        executeTool: opts.executeTool,
        plan: opts.plan,
        planner: builder.isClaude.value ? opts.planner : undefined,
        onAck: opts.onAck,
        onPlan: opts.onPlan,
        agents: opts.deadlineAt ? { deadlineAt: opts.deadlineAt, stopSignal: opts.laneStopSignal } : undefined,
        ...(opts.maxRounds ? { maxRounds: opts.maxRounds } : {}),
        ...(opts.slice ? { slice: opts.slice } : {}),
        onAgentLog: opts.onAgentLog,
        signal: opts.signal,
        onTurnBoundary: () => {
          turnBuf = ''
          opts.onTurnBoundary?.()
          opts.onText(turnBuf)
        },
        onDelta: (delta) => {
          turnBuf += delta
          opts.onText(turnBuf)
        },
        onThinking: opts.onThinking,
        onPhase: opts.onPhase,
        onToolStart: opts.onToolStart,
        onToolEnd: opts.onToolEnd,
        onAgent: opts.onAgent,
        onTodo: opts.onTodo,
        onPlot: opts.onPlot,
        onApiSpec: opts.onApiSpec,
        verify: opts.verify,
        onSearchStart: opts.onSearchStart,
        onSearchResult: opts.onSearchResult,
        onWidgetCodeDelta: (patch) => {
          if ('replace' in patch) { codeBuf = patch.replace; codePath = patch.path }
          else codeBuf += patch.append
          opts.onWidgetCodeDelta?.(codeBuf, codePath)
        },
        onUsage: (u, info) => {
          opts.onRoundUsage?.(u, info)
          opts.onUsage?.(u)
        }
      })
    }

    let buffer = ''
    let sawText = false
    // Model-aware: Haiku 4.5 takes a fixed thinking budget and rejects `effort`.
    const thinking = normalizeThinking(opts.thinking, opts.model)
    // Where thinking cannot be switched off, "off" is effort low (as in widgetRequestBase).
    const effort = normalizeEffort(opts.effort ?? (!opts.thinking && isAlwaysThinkingModel(opts.model) ? 'low' : undefined), opts.model)
    const stream = client.messages.stream({
      model: opts.model,
      max_tokens: opts.maxTokens,
      ...(thinking ? { thinking } : {}),
      ...(effort ? { output_config: { effort } } : {}),
      system: cachedSystem(opts.system),
      messages: [{ role: 'user', content: opts.userContent }]
    }, opts.signal ? { signal: opts.signal } : undefined)
    stream.on('thinking', (delta) => {
      opts.onPhase?.('thinking')
      opts.onThinking?.(delta)
    })
    stream.on('text', (delta) => {
      if (!sawText) { sawText = true; opts.onPhase?.('writing') }
      buffer += delta
      opts.onText(buffer)
    })
    const message = await stream.finalMessage()
    const usage = usageFromMessage(message as { usage?: unknown })
    if (usage) opts.onUsage?.(usage)
    return buffer
  }

  // platform: stream from the Nitro proxy (existing behavior). Carry the user's
  // selected model in the body so platform mode honors the Settings model picker
  // instead of always running Opus server-side (the server validates it).
  // Deadline the OPEN, not the stream: `fetch` has no timeout of its own, so a socket
  // that black-holes before the response headers left the turn hanging forever with the
  // one-turn-at-a-time lock held — the same failure stallGuarded fixes for the body, one
  // step earlier (see codegen/streamWatchdog.ts).
  const open = deadlineSignal(opts.signal, AI_STREAM_OPEN_MS)
  let res: Response
  try {
    res = await fetch(opts.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(opts.body as Record<string, unknown>), model: opts.model }),
      signal: open.signal
    })
  } finally {
    open.settle()
  }
  if (!res.ok || !res.body) {
    // Out of credits: the server reserved nothing and spent nothing. Surface a typed
    // error the UI catches to show the top-up / upgrade (and "switch to your own key")
    // prompt, and sync the displayed balance to reality.
    if (res.status === 402) {
      const payload = await res.json().catch(() => ({}) as Record<string, unknown>)
      const data = (payload as { data?: { balance?: number }; balance?: number })
      const balance = Number(data?.data?.balance ?? data?.balance ?? 0)
      useCredits().refresh()
      throw new InsufficientCreditsError(balance)
    }
    if (res.status === 401) {
      throw new AuthRequiredError()
    }
    throw await aiTransportError(res, 'Generation failed')
  }
  // Stall-guarded: a black-holed connection never closes and never errors, so an
  // unguarded read() would hang forever — holding `generating` true and the composer
  // locked for the rest of the session (see codegen/streamWatchdog.ts).
  const reader = stallGuarded(res.body.getReader(), opts.stallMs)
  const decoder = new TextDecoder()
  // The platform stream interleaves activity records (ACTIVITY_MARKER + JSON + '\n')
  // with the code text, plus TURN_RESET between turns and a USAGE_MARKER trailer at
  // the end. Drain and dispatch the activity records first, then apply the existing
  // turn-reset + usage-trailer stripping to the remaining code text. A server that
  // emits no records leaves the code text untouched (backward compatible).
  let codeBuffer = '' // code text, records stripped (still carries \f and the \x1f trailer)
  let pending = '' // trailing bytes holding a not-yet-complete activity record
  // How the stream ENDED, which is the difference between "the model answered" and
  // "the connection died before it said anything". The proxy answers 200 the moment
  // it opens the stream, so an upstream failure after that point arrives as a
  // truncated body, not a status — and a zero-byte truncation used to be returned
  // from here as a perfectly ordinary empty generation.
  let failure: Extract<ActivityEvent, { t: 'error' }> | null = null
  let sawDone = false
  // The server handed this build to its next slice (a long build): not the answer.
  let continuesAs: string | null = null
  let sawWidgetCode = false
  // The module reassembled from the stream's code patches — 'widget-delta' opens it,
  // 'widget-append' extends it. Callers are handed the accumulated snapshot.
  let widgetCode = ''
  let widgetPath: string | undefined
  const dispatch = (ev: ActivityEvent) => {
    if (ev.t === 'done') sawDone = true
    else if (ev.t === 'error') failure = ev
    else if (ev.t === 'thinking') { opts.onPhase?.('thinking'); opts.onThinking?.(ev.d) }
    else if (ev.t === 'phase') opts.onPhase?.(ev.phase as ActivityLoopPhase)
    else if (ev.t === 'tool') {
      // `args` is the bounded structured input a current server sends; an older one sent
      // only the label, which every reader accepts under `path` (see toolInputLabel).
      const input = (ev.args ?? { path: ev.input ?? '' }) as Record<string, unknown>
      if (ev.done) opts.onToolEnd?.({ id: ev.id, name: ev.name, input, ok: ev.ok, result: ev.result, meta: ev.meta, ms: ev.ms, agent: ev.agent })
      else opts.onToolStart?.({ id: ev.id, name: ev.name, input, agent: ev.agent })
    }
    else if (ev.t === 'agent') {
      const { t: _t, ...agent } = ev
      opts.onAgent?.(agent)
    }
    else if (ev.t === 'agent-log') {
      const { t: _t, ...line } = ev
      opts.onAgentLog?.(line)
    }
    else if (ev.t === 'ack') opts.onAck?.(ev.d)
    else if (ev.t === 'plan') opts.onPlan?.(ev.plan)
    else if (ev.t === 'timing') opts.onTiming?.(ev.timings)
    else if (ev.t === 'api-spec') opts.onApiSpec?.(ev.spec as WidgetApiSpec)
    else if (ev.t === 'continue') continuesAs = ev.jobId
    else if (ev.t === 'todo') opts.onTodo?.(ev.items)
    else if (ev.t === 'plot') opts.onPlot?.(ev.spec)
    else if (ev.t === 'browser-tool') opts.onBrowserTool?.({ jobId: ev.jobId, toolUseId: ev.toolUseId, name: ev.name, input: ev.input })
    else if (ev.t === 'usage') {
      opts.onRoundUsage?.(
        { inputTokens: ev.input, outputTokens: ev.output, cacheReadTokens: ev.cacheRead, cacheWriteTokens: ev.cacheWrite },
        { round: ev.round, agent: ev.agent }
      )
    }
    else if (ev.t === 'search') {
      // A current server keys the pair by the server_tool_use id; an older one sent only
      // the query, which is a stable enough key within one turn.
      const toolUseId = ev.id ?? ev.query ?? 'web-search'
      if (ev.done) opts.onSearchResult?.({ toolUseId, results: ev.results ?? [], error: ev.error, agent: ev.agent })
      else opts.onSearchStart?.({ toolUseId, query: ev.query, agent: ev.agent })
    }
    else if (ev.t === 'widget-delta') {
      sawWidgetCode = true
      widgetCode = ev.code
      widgetPath = ev.path
      opts.onWidgetCodeDelta?.(widgetCode, widgetPath)
    }
    else if (ev.t === 'widget-append') {
      sawWidgetCode = true
      widgetCode += ev.d
      opts.onWidgetCodeDelta?.(widgetCode, widgetPath)
    }
    else if (ev.t === 'widget') { sawWidgetCode = true; widgetCode = ev.code; opts.onWidgetCode?.(ev.code, ev.files) }
  }
  // Drop everything up to and including the last turn-reset marker, so a server-run
  // tool loop's intermediate turns never pollute the final code.
  const keepLastTurn = () => {
    const i = codeBuffer.lastIndexOf(TURN_RESET)
    if (i < 0) return
    // Every reset in this chunk is a round boundary the transcript wants to hear about.
    for (let k = 0; k <= i; k++) if (codeBuffer[k] === TURN_RESET) opts.onTurnBoundary?.()
    codeBuffer = codeBuffer.slice(i + 1)
  }
  // The usage trailer (marker + JSON, possibly split across chunks) is transport
  // metadata — never show it as text.
  const visible = () => {
    const i = codeBuffer.indexOf(USAGE_MARKER)
    return i >= 0 ? codeBuffer.slice(0, i) : codeBuffer
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    pending += decoder.decode(value, { stream: true })
    const drained = drainActivity(pending)
    pending = drained.rest
    drained.events.forEach(dispatch)
    codeBuffer += drained.text
    keepLastTurn()
    opts.onText(visible())
  }
  pending += decoder.decode()
  const final = drainActivity(pending)
  final.events.forEach(dispatch)
  codeBuffer += final.text
  // final.rest (an unterminated activity record, if any) is junk — drop it.
  keepLastTurn()
  const { text, usage } = splitUsageTrailer(codeBuffer)
  if (usage) opts.onUsage?.(usage)
  // The server settled this generation's credit spend either way (a failed turn
  // releases its hold in full) — sync the balance before deciding the outcome.
  useCredits().refresh()

  // A long build's first slice ended and the turn goes on server-side from its checkpoint.
  // Whatever this slice streamed is work in progress, never the turn's result — the caller
  // must not commit it (see BuildContinuesError); it follows the job instead.
  if (continuesAs) throw new BuildContinuesError(continuesAs)
  // The proxy told us it failed, in the only channel it had left. Re-type the frame so
  // the caller sees the same typed error a pre-stream HTTP failure would have raised.
  if (failure) throw aiErrorFromFrame(failure, 'Generation failed')
  // Nothing at all came back: no text, no widget code, no usage, and no clean-finish
  // marker. That is a truncated response, NOT a successful empty generation — which is
  // what it used to be returned as, giving the widget builder a blank assistant bubble
  // with no error, no Retry and no way forward. Nothing was charged; it is safe to retry.
  if (!sawDone && !text.trim() && !sawWidgetCode && !usage) throw new AiStreamInterruptedError()
  // Work arrived, then the body stopped with no clean-finish marker: the connection or the
  // Worker died mid-turn. What streamed is a build cut off half-way — files written, nothing
  // checked — and returning it let the caller commit it and deploy its backend as if the
  // turn had finished (a backend whose app.json already named routes the code did not yet
  // export). A platform turn is a durable job: it carries on server-side from its last
  // checkpoint, so the caller follows that instead.
  if (!sawDone) throw new AiStreamInterruptedError(true)

  opts.onText(text)
  return text
}

/**
 * Short human title for a prompt. Mirrors server/api/widgets/title.post.ts in
 * private mode. Never throws, and every path that can't reach the model — no key,
 * no credits, offline, or an answer that turned out to be a refusal rather than a
 * name — falls back to a title derived from the prompt itself, so a widget is
 * never left sitting on the canvas as "Widget 3". Returns '' only when the prompt
 * yields nothing to name it after, and then the placeholder stands.
 *
 * Auto-naming spends (a few dozen) tokens, so each successful call records a
 * 'title' event in the usage history.
 *
 * DEADLINED, because the caller treats this as fire-and-forget while a flag it owns
 * (`naming`) stays true until this settles — and `naming` disables the composer. With no
 * timeout on either transport, a request whose socket black-holed never settled, so the
 * widget's composer stayed disabled for the rest of the session with no Stop to press:
 * the auto-title only runs on a widget's FIRST message, which is exactly when the builder
 * was reported to freeze. A name is worth a few seconds and not one second more.
 */
export const TITLE_TIMEOUT_MS = 15_000

export async function generateTitle(prompt: string, opts: { widgetId?: string } = {}): Promise<string> {
  return (await generateNameAndIcon(prompt, opts)).title
}

/** A widget's name and an icon choice for it, from ONE call (~/widgets/iconChoice). `icon` is
 *  null whenever the model named something off-list or the call fell back to the prompt. */
export interface GeneratedName {
  title: string
  icon: Omit<WidgetIconPending, 'at'> | null
}

export async function generateNameAndIcon(prompt: string, opts: { widgetId?: string } = {}): Promise<GeneratedName> {
  const text = prompt.trim()
  if (!text) return { title: '', icon: null }
  const fallback = (): GeneratedName => ({ title: titleFromPrompt(text), icon: null })
  const { mode } = useApiKey()
  const logUsage = (usage: TokenUsage | null) => {
    if (!usage || totalTokens(usage) === 0) return
    void recordUsage({ kind: 'title', mode: mode.value, model: TITLE_MODEL, label: text, usage, ...(opts.widgetId ? { widgetId: opts.widgetId } : {}) })
  }
  const deadline = deadlineSignal(undefined, TITLE_TIMEOUT_MS)
  try {
    if (mode.value === 'private') {
      const builder = useBuilderProvider()
      await builder.whenProviderReady()
      if (!builder.privateReady.value) return fallback()
      const client = await builder.createPrivateClient()
      const message = await client.messages.create(
        {
          model: TITLE_MODEL,
          max_tokens: NAME_AND_ICON_MAX_TOKENS,
          ...TITLE_REQUEST_OPTIONS,
          system: NAME_AND_ICON_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: text }]
        },
        { signal: deadline.signal }
      )
      logUsage(usageFromMessage(message))
      const raw = message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
      return parseNameAndIcon(raw, text)
    }
    const res = await fetch('/api/widgets/title', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // widgetId files the spend under the widget in its Stats tab (server-side activity).
      body: JSON.stringify({ prompt: text, ...(opts.widgetId ? { widgetId: opts.widgetId } : {}) }),
      signal: deadline.signal
    })
    if (!res.ok) return fallback()
    const data = (await res.json()) as { title?: string; icon?: unknown; usage?: unknown }
    logUsage(coerceUsage(data.usage))
    return {
      title: (data.title ?? '').trim() || titleFromPrompt(text),
      // Re-checked here: the route's answer is network data like any other.
      icon: parseIconFromReply(data.icon)
    }
  } catch {
    // Includes the deadline firing: a name derived from the prompt is a perfectly good
    // answer, and the point is that this function ALWAYS answers.
    return fallback()
  } finally {
    deadline.settle()
  }
}

/**
 * Fold the older half of a widget-builder conversation into one summary.
 *
 * The builder re-sends its whole transcript on every turn, so a long thread pays for
 * its own history on each request. This trades those turns for a briefing that keeps
 * what later turns actually need (see WIDGET_SUMMARY_SYSTEM) and drops the rest.
 *
 * Shaped exactly like generateTitle above — the two are the only small, single-turn AI
 * calls the builder makes — including the dual transport (browser-direct on a BYOK key,
 * credit-gated proxy otherwise) and its own usage record. It deliberately does NOT go
 * through /api/widgets/generate: that route builds widgets, and a summariser pointed at
 * the chat system prompt would write another one.
 *
 * Returns '' when there is nothing usable, and the caller must then keep the transcript
 * it has — replacing a conversation with an empty summary destroys it.
 */
export const SUMMARIZE_TIMEOUT_MS = 60_000

export async function summarizeWidgetChat(opts: {
  transcript: string
  model: string
  signal?: AbortSignal
  /** The widget whose chat is compacted, for its Stats tab. */
  widgetId?: string
}): Promise<{ summary: string, usage: TokenUsage | null }> {
  const transcript = opts.transcript.trim()
  if (!transcript) return { summary: '', usage: null }
  const { mode } = useApiKey()
  const deadline = deadlineSignal(opts.signal, SUMMARIZE_TIMEOUT_MS)
  try {
    if (mode.value === 'private') {
      const builder = useBuilderProvider()
      await builder.whenProviderReady()
      if (!builder.privateReady.value) return { summary: '', usage: null }
      const client = await builder.createPrivateClient()
      const message = await client.messages.create(
        {
          model: opts.model,
          max_tokens: WIDGET_SUMMARY_MAX_TOKENS,
          system: WIDGET_SUMMARY_SYSTEM,
          messages: [{ role: 'user', content: transcript }]
        },
        { signal: deadline.signal }
      )
      const text = message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim()
      return { summary: text, usage: usageFromMessage(message) }
    }
    const res = await fetch('/api/widgets/summarize', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transcript, model: opts.model, ...(opts.widgetId ? { widgetId: opts.widgetId } : {}) }),
      signal: deadline.signal
    })
    if (!res.ok) {
      // Same typed surface as a build turn: the caller shows a top-up prompt for 402
      // and a sign-in gate for 401 rather than "compaction failed".
      if (res.status === 402) {
        const payload = await res.json().catch(() => ({}) as Record<string, unknown>)
        const data = payload as { data?: { balance?: number }, balance?: number }
        const balance = Number(data?.data?.balance ?? data?.balance ?? 0)
        useCredits().refresh()
        throw new InsufficientCreditsError(balance)
      }
      if (res.status === 401) throw new AuthRequiredError()
      throw await aiTransportError(res, 'Could not compact the conversation')
    }
    const data = (await res.json()) as { summary?: string, usage?: unknown }
    return { summary: (data.summary ?? '').trim(), usage: coerceUsage(data.usage) }
  } finally {
    deadline.settle()
  }
}
