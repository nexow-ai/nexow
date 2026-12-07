// The types of the widget codegen tool loop, shared by its modules. Callers import them
// from ~/codegen/widgetToolLoop (the facade), which re-exports the public ones.

import type { PlotSpec } from '../replTool'
import type { TokenUsage } from '../usage'
import type { ActivityLoopPhase, AgentActivity, AgentLogActivity, PlanActivity } from '../activity'
import type { TeamState } from '../turnPlanner'
import type { TeamMode } from '../teamMode'
import type { TurnTimer } from '../turnTimings'
import type { ToolCallContext, ToolExecution, WidgetTodoItem, WidgetToolMeta } from '../turnEvents'
import type { WidgetFile } from '~/widgets/files'
import type { WidgetApiSpec } from '~/widgets/apiSpec'

/** A model-facing tool definition (structurally an Anthropic.Tool; typed locally
 *  so this module imports no SDK and stays usable on both client and server). */
export interface ToolDef {
  name: string
  description: string
  input_schema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
  /**
   * Stream this tool's input as it is generated instead of after the API has buffered
   * and validated each whole parameter. Without it a write_file of a 30KB module was
   * held back until the model had finished writing it — measured: 33 s of nothing,
   * then the entire file in one event. The API no longer validates such an input, so
   * the loop does (see invalidToolInput). Only on the tools that carry file bodies.
   */
  eager_input_streaming?: boolean
}

/** An Anthropic server tool spec (executed by Anthropic, not by our executor). */
export interface ServerToolSpec {
  type: string
  name: string
  [k: string]: unknown
}

/** One web-search result surfaced in the recorded action list. */
export interface WidgetSearchResult {
  title: string
  url: string
}

/**
 * One step of the live write_widget stream: open a module (`replace`) or extend the
 * one already open (`append`).
 *
 * This is a patch and not a snapshot for a reason that was costing whole builds. The
 * SDK's `inputJson` event hands back the ENTIRE accumulated tool input on every
 * `input_json_delta` — so forwarding `snapshot.code` re-sent the whole module on every
 * chunk, and the bytes crossing the wire grew as the SQUARE of the module's size. A
 * 45 KB module streams in ~2500 deltas: ~56 MB of JSON-escaped, TextEncoder-ed,
 * enqueued text for 45 KB of code. On a Worker that is minutes of CPU and buffered
 * memory, which is exactly what "nothing for two minutes, then the whole widget at
 * once" looks like from the browser — the code was not arriving late, it was arriving
 * in a flood the connection could not carry. Small widgets stayed under the knee of
 * the curve, which is why this only ever bit an already-large widget.
 *
 * Patches make the stream linear: 45 KB of code costs 45 KB on the wire.
 *
 * `path` names the file a `replace` opens (write_file); absent for write_widget.
 */
export type WidgetCodePatch = { replace: string; path?: string } | { append: string }

/**
 * One turn of a chat conversation on the wire. `content` is plain text for every
 * turn the user typed on its own; a turn that carries attachments sends the
 * Anthropic content-block list instead (image / document blocks before the text),
 * which is passed through untouched by the loop, the transport and the proxy —
 * hence `unknown[]` rather than a re-declaration of the SDK's block union.
 */
export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string | unknown[]
}

// Minimal structural views of the Anthropic SDK surface the loop touches, so the
// same code runs against the browser client and the server client with no SDK
// import or version coupling.
export interface ContentBlock {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  /** web_search_tool_result: the id of the server_tool_use it answers. */
  tool_use_id?: string
  /** web_search_tool_result content (array of results, or an error object). */
  content?: unknown
  [k: string]: unknown
}
export interface MessageStreamLike {
  on(event: 'text', cb: (delta: string) => void): unknown
  on(event: 'thinking', cb: (delta: string, snapshot: string) => void): unknown
  /** Raw SSE events — each tool block's input JSON as it streams. */
  on(event: 'streamEvent', cb: (event: {
    type: string
    index?: number
    content_block?: { type: string; name?: string }
    delta?: { type: string; partial_json?: string }
  }) => void): unknown
  finalMessage(): Promise<{ content?: ContentBlock[]; usage?: unknown; stop_reason?: string | null }>
}
export interface MessageParam {
  role: 'user' | 'assistant'
  content: unknown
}
export interface AnthropicLike {
  messages: {
    stream(args: Record<string, unknown>, options?: { signal?: AbortSignal; maxRetries?: number }): MessageStreamLike
  }
  /** The beta surface — fast mode (`speed`) is only accepted there. */
  beta?: {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }): MessageStreamLike
    }
  }
}

export interface WidgetToolLoopOptions {
  requireDesign?: boolean
  client: AnthropicLike
  model: string
  maxTokens: number
  thinking?: boolean
  /** Anthropic output effort (output_config.effort) — 'high' for the deep-think
   *  toggle; omit for the model default. */
  effort?: string
  /** 'fast' runs the turn at fast output speed (fast mode — see FAST_CODEGEN_MODEL). */
  speed?: 'fast'
  /**
   * How many agents this turn may run (the composer's Turbo button — see ~/codegen/teamMode):
   * 'solo' refuses every delegation and skips the planned team, 'turbo' widens the team to
   * TURBO_MAX_AGENTS, absent keeps the original width. The builder is told which, in a note
   * on the current user turn, so its plan matches what the loop will allow.
   */
  team?: TeamMode
  /** Anthropic server tools (web_search) merged into the request alongside the
   *  client tools. Executed by Anthropic; results ride back in the message content. */
  serverTools?: ServerToolSpec[]
  system: string
  /** The fully-built user message (capability cards, briefs, doc index, request).
   *  Ignored when `history` is supplied. */
  userContent: string
  /** Full prior conversation to seed the loop with (chat mode). When present it
   *  REPLACES the single `userContent` user message — the last entry is the current
   *  user turn (already built with its context, and carrying content blocks when the
   *  user attached files). */
  history?: ChatTurn[]
  /** Tools to expose; pass [] to run a plain single-turn generation. */
  tools: ToolDef[]
  /** Resolve a tool call to the result fed back to the model: a string, or a ToolExecution
   *  carrying `ok` and structured `meta` for the transcript row. `ctx.agent` names the
   *  subagent lane calling (absent = the builder), so a draft can scope its reads. */
  executeTool: (name: string, input: Record<string, unknown>, ctx?: ToolCallContext) => Promise<string | ToolExecution>
  /** Plan mode: this turn plans and changes nothing — the write tools (and write_api_spec)
   *  are refused with a steer; reads, probes, docs, search and delegation still run. */
  plan?: boolean
  /** Arms run_agent (chat mode). `deadlineAt` is the turn's hard end (epoch ms): no child
   *  starts without MIN_SUBAGENT_TIME_MS left, and every child's box is clamped to it.
   *  Absent = delegation is off for this run (one-shot mode, the sweep's re-runs). */
  agents?: {
    deadlineAt: number
    budget?: RoundBudget
    /** Output tokens the turn can still pay for, across every lane (the credit hold). A
     *  child's max_tokens is clamped to it, so a team of agents cannot outspend the hold. */
    outputLeft?: () => number
    /** The owner's per-lane Stop (see ~/crew/crewStops): aborting it ends that lane only,
     *  which reports what it wrote; the rest of the team carries on. */
    stopSignal?: (laneId: string) => AbortSignal | undefined
  }
  /**
   * The FRONT DOOR (see turnPlanner): acknowledge the turn at once and, on a widget with no
   * code yet, maybe start a planned team. Armed by the caller, and only for Anthropic models.
   * Skipped on a resumed slice, in plan mode, on a tight budget and when the turn carries
   * attachments, which the small call would not see.
   */
  planner?: {
    userText: string
    files: readonly WidgetFile[]
    greenfield: boolean
    /** What this turn is billed under (Turbo differs from `model`). */
    billingModel: string
  }
  /** A delta of the front door's acknowledgement. Never the builder's text channel. */
  onAck?: (delta: string) => void
  /** A planned team was accepted, before its agents start. */
  onPlan?: (plan: PlanActivity) => void
  /** Records where the turn's time goes. */
  timer?: TurnTimer
  /** A subagent's live log line (its prose, reasoning, round boundaries, file opens) — for
   *  its task card. Never routed to the builder's onDelta / onThinking. */
  onAgentLog?: (e: AgentLogActivity) => void
  /**
   * Any raw stream event at all — a token, a reasoning delta, a chunk of a tool call's input
   * JSON, the API's own pings — from the builder or any subagent (children inherit it). The
   * caller's STALL watchdog keys on this: a round busy writing a large tool call (eight
   * detailed agent specs, measured live at several minutes) streams nothing else, and must
   * never be mistaken for a stuck one.
   */
  onActivity?: () => void
  /**
   * DURABLE SLICING (the server executors). A long build is not one request: it runs as
   * slices, each in a fresh worker with a fresh clock, resuming from a checkpoint — so a
   * build of any size finishes instead of hitting a wall-clock limit.
   *
   * `onCheckpoint` fires after every completed round with everything needed to resume;
   * `shouldYield` is asked before each new round (never before the slice's first): true →
   * the loop throws LoopYield carrying the checkpoint, and the caller hands the turn to the
   * next slice. `resume` seeds the loop from a previous slice's checkpoint.
   */
  slice?: {
    resume?: LoopCheckpoint
    onCheckpoint?: (cp: LoopCheckpoint) => void
    shouldYield?: () => boolean
  }
  /** The VERIFIER agent (chat mode): as soon as write_widget lands, lint the module
   *  and probe its unverified ctx.data.http() endpoints — concurrently with the
   *  model writing its prose — then spend up to `maxRepairRounds` automatic extra
   *  rounds fixing what was found, still inside this same turn. The verifier's own
   *  probes run through `executeTool('probe_url', …)`, so all three executors serve
   *  it identically. It never rejects a build: an internal failure verifies clean. */
  verify?: {
    /** Static check of the written module (e.g. lintWidgetCode); [] when clean. `files`
     *  is the whole tree when the executor has one, so cross-file imports can be checked. */
    lint?: (code: string, files?: WidgetFile[]) => string[]
    /** Extra repair rounds the verifier may spend (default 1). */
    maxRepairRounds?: number
    /**
     * The tree as the executor's draft now stands (entry + every file), or null before
     * anything was written. Read after each tool round: a change in the tree — from ANY
     * file tool, not only write_widget — is what arms the verifier. Without it the loop
     * can only see write_widget's input, and a build made with write_file / edit_file
     * shipped with no lint, no probes and no repair round at all.
     */
    snapshot?: () => { code: string; files: WidgetFile[] } | null
    /**
     * Check a tree with a backend for real, without touching what is deployed (see
     * preflightBackend), once its lint and probes are clean. Issues buy the same repair
     * rounds. A check that could not run is clean: it never blocks a build.
     */
    preflight?: (files: WidgetFile[]) => Promise<string[]>
    /**
     * Run the finished tree for real in the user's browser and return what broke (see
     * ~/widgets/draftCheck), once everything static is clean. Same rules as preflight: a run
     * that could not happen is clean.
     */
    dryRun?: (files: WidgetFile[]) => Promise<string[]>
    /** The tree as the TURN found it: what tells a module this turn made too big from one it
     *  only fixed a line of. */
    baseline?: readonly WidgetFile[]
  }
  /** A concurrent build agent (the verifier) changed state — for the agent lanes
   *  the builder tab renders alongside the main activity feed. */
  onAgent?: (ev: AgentActivity) => void
  /** Each text delta of the CURRENT assistant turn, streamed live. */
  onDelta: (delta: string) => void
  /** Each summarized-thinking delta, so the UI can show live reasoning instead of a
   *  blank pause. Only fires when thinking is enabled (adaptive + summarized). */
  onThinking?: (delta: string) => void
  /** A coarse phase transition (thinking / reading-docs / writing / repairing). */
  onPhase?: (phase: ActivityLoopPhase) => void
  /**
   * The model declared the widget's HTTP API (write_api_spec).
   *
   * Providing this is what ARMS the tool: a build that cannot persist a spec must
   * not advertise the ability to write one, or the model spends a round on
   * something that is then silently dropped. See ~/codegen/apiSpecTool.
   */
  onApiSpec?: (spec: WidgetApiSpec) => void
  /** A tool call is about to run (before executeTool). `id` is the tool_use id (synthetic
   *  for the verifier's probes); `agent` attributes it to a concurrent lane — 'verifier' or a
   *  subagent's tool_use id; absent = the main builder. */
  onToolStart?: (info: { id?: string; name: string; input: Record<string, unknown>; agent?: string }) => void
  /** A tool call finished (after executeTool resolves/throws, or a refusal): whether it
   *  succeeded, what the model was told, structured meta for the row, and how long it took. */
  onToolEnd?: (info: {
    id?: string
    name: string
    input: Record<string, unknown>
    ok: boolean
    result: string
    meta?: WidgetToolMeta
    ms: number
    agent?: string
  }) => void
  /** The model replaced its todo list (set_todos) — the whole list, every time. */
  onTodo?: (items: WidgetTodoItem[]) => void
  /** The model drew a chart inline (plot_data) — validated and capped. */
  onPlot?: (spec: PlotSpec) => void
  /** The model kicked off a web_search server-tool call (query known). */
  onSearchStart?: (info: { toolUseId: string; query?: string; agent?: string }) => void
  /** A web_search returned (or errored) — results for the recorded action list. */
  onSearchResult?: (info: { toolUseId: string; results: WidgetSearchResult[]; error?: string; agent?: string }) => void
  /** Incremental write_file / write_widget tool input as the model streams the source
   *  (chat mode). See WidgetCodePatch: `replace` opens a file, `append` extends
   *  it. NEVER the whole snapshot per event — that was quadratic (see below). */
  onWidgetCodeDelta?: (patch: WidgetCodePatch) => void
  /** Fired when a new assistant turn begins (after the first), so the consumer can
   *  reset its display — the final, code-bearing turn replaces the previous one. */
  onTurnBoundary?: () => void
  /** Fired after each completed assistant turn with THAT TURN's token usage (tool
   *  turns included — they're billed too). The caller accumulates; turns whose
   *  response carries no usage (fakes/partials) report nothing. */
  onUsage?: (turnUsage: TokenUsage, info: { round: number; agent?: string }) => void
  /** Hard cap on assistant turns (tool round-trips + 1). */
  maxRounds?: number
  /** Aborts the in-flight generation — wired by the server route to a client
   *  disconnect (ReadableStream.cancel) or an overall timeout, so an abandoned or
   *  stalled run stops spending tokens. */
  signal?: AbortSignal
}

/**
 * The model rounds one turn may spend, shared between the builder and its subagents.
 * The parent takes one per model call; a child takes one too but must leave
 * PARENT_RESERVE behind, so a research agent can never consume the parent's answer
 * round or the verifier's repair round.
 */
export interface RoundBudget {
  /** Claim one round; false when none is left past `reserve`. */
  take(reserve?: number): boolean
  readonly remaining: number
}

/** A refusal for a tool the current lane may not call, or null to proceed. */
export type ToolPolicy = (name: string, input: Record<string, unknown>) => string | null

/**
 * Everything a later slice needs to carry a chat turn on exactly where this one stopped.
 *
 * `tail` is the conversation AFTER the seeded history — every completed round's assistant
 * content (thinking blocks with their signatures, tool_use blocks) and tool results, the
 * same bytes the next request would have sent. The history itself is not repeated: the
 * caller stores it once (the job payload) and the resumed loop re-seeds from it, which keeps
 * a checkpoint small and the cached prefix byte-identical across slices.
 */
export interface LoopCheckpoint {
  v: 1
  tail: MessageParam[]
  /** Main-loop rounds already run (the next slice continues the count toward maxRounds). */
  rounds: number
  /** Model calls numbered so far (usage rows keep counting). */
  roundNo: number
  /** The shared research/review/builder round budget left. */
  budget: number
  /** The build agents' round pool left. */
  buildBudget: number
  spawned: number
  spawnedBuild: number
  lastTodos: string | null
  lastTurnText: string
  probed: string[]
  thoughtBefore: boolean
  /** A planned team still running when this was written. A resume hands the builder its
   *  reports and what is unfinished; it never re-plans or re-runs a finished agent. */
  team?: TeamState
  /** Files this turn has written so far (the builder's and its build agents'), for the
   *  end-of-turn split pass (see ~/codegen/granularity). Absent on older checkpoints. */
  touched?: string[]
  /** Text added to the last user message on resume (e.g. "this step was cut off — the files
   *  now stand as …"). Consumed once. */
  note?: string
}

/** What runWidgetToolLoop knows about itself when it runs as a subagent. */
export interface LoopInternals {
  depth: number
  budget: RoundBudget
  policy: ToolPolicy | null
  /** Rounds this lane must leave in `budget` (PARENT_RESERVE for a shared pool, 0 for a
   *  lane with a pool of its own). */
  reserve?: number
  /** The builder offered write_api_spec. A lane may never call it (its role policy refuses),
   *  but must still OFFER it: the tool list is part of the cached prefix, so a lane with a
   *  different list would miss the builder's cache entry and write its own. */
  apiSpecOffered?: boolean
}

/** How a lane is started, for what only the loop may decide. Never read from a tool input:
 *  a model must not be able to claim another team or supply another contract. */
export interface LaneLaunch {
  team?: string
  title?: string
  contract?: string
  /** The lane is on a board (a run_agents team): a refusal must show on it as failed. */
  visible?: boolean
  /** Wait for this before starting (a planned team's stagger). */
  gate?: Promise<void>
  /** The lane's first stream event: opens the gate for the rest of its team. */
  onFirstByte?: () => void
}

export type ToolResultBlock = { type: 'tool_result'; tool_use_id?: string; content: string; is_error?: boolean }
