// The widget codegen tool loop — shared, transport-agnostic, so private (BYOK,
// browser→Anthropic) and platform (Nitro→Anthropic) modes get IDENTICAL retrieval
// behaviour. The caller supplies the Anthropic client and a tool executor; this
// module owns the multi-turn orchestration and the streaming/turn-reset protocol.
//
// Why share it: the only thing that differs between modes is who holds the key and
// who reads the docs. Keeping the loop (and the tool schema) in one place means the
// two modes can never drift in which tools exist, how thinking blocks are carried
// across turns, or how intermediate (tool-call) turns are suppressed.

import { cachedSystem, normalizeEffort, normalizeThinking } from './config'
import { usageFromMessage, type TokenUsage } from './usage'
import type { ActivityLoopPhase } from './activity'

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
}

/** The single retrieval tool: pull one venue reference doc on demand. The paths it
 *  accepts are the ones injected into the prompt under "Available reference docs". */
export const WIDGET_DOC_TOOLS: ToolDef[] = [
  {
    name: 'get_venue_doc',
    description:
      "Read the full text of one venue API reference doc listed under \"Available reference docs\" " +
      'in the request. Call it BEFORE writing code that depends on exact endpoint paths, ' +
      'parameter names, symbol formats or response fields. Pass the path exactly as listed, ' +
      "e.g. 'oanda/v20/endpoints/Order.md'.",
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Doc path exactly as listed in Available reference docs.' }
      },
      required: ['path']
    }
  }
]

/** The endpoint-verification tool: GET a public keyless https endpoint through the
 *  SAME server proxy ctx.data.http() uses at runtime, mid-generation, so the model
 *  can confirm an endpoint exists and read its real response shape before writing
 *  code that depends on it. Result formatting lives in codegen/probe.ts (shared by
 *  all three executors). */
export const PROBE_URL_TOOL: ToolDef = {
  name: 'probe_url',
  description:
    'Fetch (GET) a public keyless https endpoint RIGHT NOW, through the same server proxy ' +
    'ctx.data.http() uses at runtime, and see the real HTTP status plus response body (truncated). ' +
    'Use it while building to verify any endpoint you have not already confirmed in this ' +
    'conversation and to read the REAL response shape before writing parsing code — never ship ' +
    'a URL written from memory unprobed. Same rules as ctx.data.http(): https only, credentials ' +
    'are never attached (do not probe authenticated venue APIs), a non-2xx status is returned, ' +
    'not thrown. The result is for YOU during this build; the widget itself must still call ' +
    'ctx.data.http({ url }) at runtime.',
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The absolute https URL to fetch.' },
      as: {
        type: 'string',
        enum: ['json', 'text'],
        description: "How to read the body (default 'json'; JSON parse failures fall back to raw text)."
      }
    },
    required: ['url']
  }
}

/** One-shot generation toolset: reference docs (when any are indexed) + the probe.
 *  Shared by the Nitro route and the BYOK client so the two modes can't drift. */
export function widgetGenerationTools(hasDocs: boolean): ToolDef[] {
  return hasDocs ? [...WIDGET_DOC_TOOLS, PROBE_URL_TOOL] : [PROBE_URL_TOOL]
}

/** The tool the CHAT loop calls to create or replace the widget's code. Separating
 *  the module source from the assistant's prose (which stays natural language) is
 *  what lets the creator be a conversation: the model asks/answers in text and emits
 *  code ONLY through this tool, so the two channels never bleed into each other. */
export const WRITE_WIDGET_TOOL: ToolDef = {
  name: 'write_widget',
  description:
    'Create or replace the widget. Pass the COMPLETE ES module source — the full ' +
    '`export async function render(ctx) { … }` module, never a diff or a fragment. ' +
    'Call this whenever you are ready to build or change the widget; it re-renders ' +
    'immediately and a new version is saved. Put NO widget code in your chat text — ' +
    'only here. After it runs, tell the user in one or two sentences what you built.',
  input_schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The full widget module source (the entire render() module).' }
    },
    required: ['code']
  }
}

/** Chat-mode toolset: read references and probe endpoints on demand AND write the
 *  widget via a tool so prose and code stay on separate channels. */
export const WIDGET_CHAT_TOOLS: ToolDef[] = [...WIDGET_DOC_TOOLS, PROBE_URL_TOOL, WRITE_WIDGET_TOOL]

/** An Anthropic server tool spec (executed by Anthropic, not by our executor). */
export interface ServerToolSpec {
  type: string
  name: string
  [k: string]: unknown
}

/** Anthropic's native web search — lets the creator look up current API details,
 *  symbol formats or examples while building. Runs server-side and bills to whoever
 *  holds the key (the user's own in BYOK, the deployment's in platform mode). Gated
 *  behind the composer's web-search toggle. */
export const WEB_SEARCH_TOOL: ServerToolSpec = { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }

/** One web-search result surfaced in the recorded action list. */
export interface WidgetSearchResult {
  title: string
  url: string
}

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
interface ContentBlock {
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
interface MessageStreamLike {
  on(event: 'text', cb: (delta: string) => void): unknown
  on(event: 'thinking', cb: (delta: string, snapshot: string) => void): unknown
  /** Partial tool input JSON as it streams (write_widget's `code` field). */
  on(event: 'inputJson', cb: (partialJson: string, jsonSnapshot: unknown) => void): unknown
  finalMessage(): Promise<{ content?: ContentBlock[]; usage?: unknown; stop_reason?: string | null }>
}
interface MessageParam {
  role: 'user' | 'assistant'
  content: unknown
}
export interface AnthropicLike {
  messages: {
    stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }): MessageStreamLike
  }
}

export interface WidgetToolLoopOptions {
  client: AnthropicLike
  model: string
  maxTokens: number
  thinking?: boolean
  /** Anthropic output effort (output_config.effort) — 'high' for the deep-think
   *  toggle; omit for the model default. */
  effort?: string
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
  /** Resolve a tool call to a string result fed back to the model. */
  executeTool: (name: string, input: Record<string, unknown>) => Promise<string>
  /** Each text delta of the CURRENT assistant turn, streamed live. */
  onDelta: (delta: string) => void
  /** Each summarized-thinking delta, so the UI can show live reasoning instead of a
   *  blank pause. Only fires when thinking is enabled (adaptive + summarized). */
  onThinking?: (delta: string) => void
  /** A coarse phase transition (thinking / reading-docs / writing / repairing). */
  onPhase?: (phase: ActivityLoopPhase) => void
  /** A get_venue_doc call is about to run (before executeTool). */
  onToolStart?: (info: { name: string; input: Record<string, unknown> }) => void
  /** A get_venue_doc call finished (after executeTool resolves/throws). */
  onToolEnd?: (info: { name: string; input: Record<string, unknown> }) => void
  /** The model kicked off a web_search server-tool call (query known). */
  onSearchStart?: (info: { toolUseId: string; query?: string }) => void
  /** A web_search returned (or errored) — results for the recorded action list. */
  onSearchResult?: (info: { toolUseId: string; results: WidgetSearchResult[]; error?: string }) => void
  /** Incremental write_widget tool input as the model streams the module source
   *  (chat mode). Fires with the best-effort partial `code` string so far. */
  onWidgetCodeDelta?: (code: string) => void
  /** Fired when a new assistant turn begins (after the first), so the consumer can
   *  reset its display — the final, code-bearing turn replaces the previous one. */
  onTurnBoundary?: () => void
  /** Fired after each completed assistant turn with THAT TURN's token usage (tool
   *  turns included — they're billed too). The caller accumulates; turns whose
   *  response carries no usage (fakes/partials) report nothing. */
  onUsage?: (turnUsage: TokenUsage) => void
  /** Hard cap on assistant turns (tool round-trips + 1). */
  maxRounds?: number
  /** Aborts the in-flight generation — wired by the server route to a client
   *  disconnect (ReadableStream.cancel) or an overall timeout, so an abandoned or
   *  stalled run stops spending tokens. */
  signal?: AbortSignal
}

/** Parse a web_search_tool_result block's content into a flat result list (mirrors
 *  the Copilot loop's parser — the wire shape is identical). */
function parseSearchResults(block: ContentBlock): { results: WidgetSearchResult[]; error?: string } {
  const content = block.content
  if (content && !Array.isArray(content) && typeof content === 'object') {
    const err = (content as Record<string, unknown>).error_code
    if (err) return { results: [], error: String(err) }
  }
  const items = Array.isArray(content) ? content : []
  const results: WidgetSearchResult[] = []
  for (const it of items) {
    if (it && typeof it === 'object') {
      const r = it as Record<string, unknown>
      if (r.type === 'web_search_result' && typeof r.url === 'string') {
        results.push({ title: typeof r.title === 'string' ? r.title : r.url, url: r.url })
      }
    }
  }
  return { results }
}

/**
 * Mark the last content block of the last message with an ephemeral cache breakpoint,
 * returning a NEW array — `messages` itself is left untouched so later `.push()`es
 * aren't tainted by a marker that belongs to this one request.
 *
 * Only the system prompt was cached before this (see cachedSystem in config.ts), so
 * every round of every tool loop — and every retry of the same turn — re-sent and
 * re-billed the ENTIRE growing conversation at full price and full latency. A
 * breakpoint here lets round 2+ of this turn's loop reuse round 1's already-processed
 * prefix, and lets the next chat turn reuse this one's cache (within the ~5 min
 * ephemeral TTL) instead of reprocessing the whole thread from scratch.
 */
function withCacheBreakpoint(messages: MessageParam[]): MessageParam[] {
  if (!messages.length) return messages
  const last = messages[messages.length - 1]!
  const blocks: unknown[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : Array.isArray(last.content)
        ? [...last.content]
        : [last.content]
  if (!blocks.length) return messages
  const lastBlock = blocks[blocks.length - 1] as Record<string, unknown>
  blocks[blocks.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
  return [...messages.slice(0, -1), { ...last, content: blocks }]
}

/** Surface any web searches performed this turn (server_tool_use start + result
 *  blocks) via the callbacks, de-duping results already emitted. */
function emitSearches(
  content: ContentBlock[],
  emitted: Set<string>,
  opts: Pick<WidgetToolLoopOptions, 'onSearchStart' | 'onSearchResult'>
): void {
  for (const b of content) {
    if (b.type === 'server_tool_use' && b.name === 'web_search' && b.id) {
      const q = (b.input as Record<string, unknown> | undefined)?.query
      opts.onSearchStart?.({ toolUseId: b.id, query: typeof q === 'string' ? q : undefined })
    } else if (b.type === 'web_search_tool_result' && b.tool_use_id && !emitted.has(b.tool_use_id)) {
      emitted.add(b.tool_use_id)
      const parsed = parseSearchResults(b)
      opts.onSearchResult?.({ toolUseId: b.tool_use_id, results: parsed.results, error: parsed.error })
    }
  }
}

/**
 * Drive a tool-using generation to completion and return the final turn's text
 * (the widget module source), streaming each turn live via onDelta.
 *
 * The model is instructed to stay SILENT on tool turns (see the contract), so in
 * practice onDelta fires only on the final code turn — the doc-fetching turns emit
 * nothing and there is no flicker. onTurnBoundary resets the consumer's display
 * between turns purely as a safety net: if the model ever does emit stray text on a
 * tool turn, it is wiped before the real code streams, instead of prefixing it.
 *
 * Thinking blocks and tool_use blocks from each assistant turn are echoed back
 * verbatim in the next request, which the API requires when extended thinking and
 * tool use are combined.
 */
export async function runWidgetToolLoop(opts: WidgetToolLoopOptions): Promise<string> {
  // Chat mode seeds the loop with the full conversation; one-shot mode with a single
  // built user message. Either way the loop appends assistant/tool turns from here.
  const messages: MessageParam[] = opts.history?.length
    ? opts.history.map((m) => ({ role: m.role, content: m.content }))
    : [{ role: 'user', content: opts.userContent }]
  const maxRounds = opts.maxRounds ?? 4
  let lastTurnText = ''
  // Server tools (web_search) merged in front of the client tools. Only allocate a
  // new array when there ARE server tools, so the common (docs/chat) path keeps the
  // caller's exact tools reference. `searchesEmitted` de-dups web_search results so a
  // belt-and-suspenders end-of-turn scan can't double-report a mid-turn search.
  const tools = opts.serverTools?.length ? [...opts.serverTools, ...opts.tools] : opts.tools
  const searchesEmitted = new Set<string>()

  for (let round = 0; round < maxRounds; round++) {
    // Stop before opening another turn if the consumer went away or we timed out.
    if (opts.signal?.aborted) throw new Error('Generation aborted')
    if (round > 0) opts.onTurnBoundary?.()

    // Model-aware: Haiku 4.5 takes a fixed thinking budget and rejects `effort`.
    const thinking = normalizeThinking(opts.thinking, opts.model)
    const effort = normalizeEffort(opts.effort, opts.model)
    const stream = opts.client.messages.stream(
      {
        model: opts.model,
        max_tokens: opts.maxTokens,
        ...(thinking ? { thinking } : {}),
        ...(effort ? { output_config: { effort } } : {}),
        // Cache the static contract prefix so rounds 2..N of the loop reuse it.
        system: cachedSystem(opts.system),
        // Cache the growing conversation too — see withCacheBreakpoint.
        messages: withCacheBreakpoint(messages),
        ...(tools.length ? { tools } : {})
      },
      opts.signal ? { signal: opts.signal } : undefined
    )

    let turnText = ''
    let sawText = false
    let sawThinking = false
    let sawWidgetCode = false
    stream.on('thinking', (delta) => {
      if (!sawThinking) { sawThinking = true; opts.onPhase?.('thinking') }
      opts.onThinking?.(delta)
    })
    stream.on('text', (delta) => {
      if (!sawText) { sawText = true; opts.onPhase?.('writing') }
      turnText += delta
      opts.onDelta(delta)
    })
    stream.on('inputJson', (_partial, snapshot) => {
      const code = typeof (snapshot as { code?: unknown } | null)?.code === 'string'
        ? (snapshot as { code: string }).code
        : ''
      if (!code) return
      if (!sawWidgetCode) { sawWidgetCode = true; opts.onPhase?.('writing') }
      opts.onWidgetCodeDelta?.(code)
    })
    const msg = await stream.finalMessage()
    const turnUsage = usageFromMessage(msg)
    if (turnUsage) opts.onUsage?.(turnUsage)
    lastTurnText = turnText

    const content = Array.isArray(msg.content) ? msg.content : []
    // Surface any web searches this turn ran (server tool — resolves in-turn).
    emitSearches(content, searchesEmitted, opts)

    const toolUses = content.filter((b) => b.type === 'tool_use')
    if (!toolUses.length) {
      // The server-tool loop hit its per-turn cap mid-turn: resend the assistant
      // content to resume (no user turn — the API detects the trailing server tool).
      if (msg.stop_reason === 'pause_turn') {
        messages.push({ role: 'assistant', content })
        continue
      }
      return turnText // final turn — pure code / answer
    }

    // Tool turn: echo the assistant content (thinking + server results + tool_use)
    // back, then the tool results, and continue.
    opts.onPhase?.('reading-docs')
    messages.push({ role: 'assistant', content })
    const results = []
    for (const tu of toolUses) {
      const name = tu.name ?? ''
      const input = (tu.input ?? {}) as Record<string, unknown>
      opts.onToolStart?.({ name, input })
      let out: string
      try {
        out = await opts.executeTool(name, input)
      } catch (e) {
        out = `Error reading doc: ${e instanceof Error ? e.message : String(e)}`
      }
      opts.onToolEnd?.({ name, input })
      results.push({ type: 'tool_result' as const, tool_use_id: tu.id, content: out })
    }
    messages.push({ role: 'user', content: results })
  }

  // Ran out of rounds still wanting tools — return whatever the last turn produced
  // rather than nothing, so the caller can lint/repair it.
  return lastTurnText
}
