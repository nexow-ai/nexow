// The Copilot agentic loop — a streaming, event-emitting, multi-turn tool loop.
// Like app/codegen/widgetToolLoop.ts it is transport-agnostic and imports no SDK
// (structural types only), so it runs against the real browser Anthropic client and
// against a fake client in tests, and can never drift from the codegen loop's rules.
//
// What it adds over widgetToolLoop:
//   - it streams THINKING and TEXT deltas (not just text) so reasoning is visible,
//   - it emits a rich event stream (onEvent) that the UI paints as a timeline of
//     steps — reasoning, web searches, tool/connection calls, the answer,
//   - it handles Anthropic SERVER tools (web_search) which resolve in-turn and only
//     require a resend on stop_reason 'pause_turn', alongside CLIENT tools which the
//     caller executes and feeds back as tool_result.
//
// Thinking + tool_use blocks are echoed back verbatim across turns, which the API
// requires when extended thinking and tools are combined (same rule the widget loop
// relies on).

import { APP_SERIAL_TOOLS } from './appActions'
import { usageFromMessage, type TokenUsage } from '~/codegen/usage'

// ── Structural views of the Anthropic SDK surface the loop touches ──
// Minimal shapes so the same code runs against the browser client and a test fake
// with no SDK import or version coupling.

interface ContentBlock {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  text?: string
  thinking?: string
  tool_use_id?: string
  content?: unknown
  [k: string]: unknown
}

interface StreamEvent {
  type: string
  index?: number
  content_block?: ContentBlock
  delta?: { type?: string, text?: string, thinking?: string, partial_json?: string, stop_reason?: string }
  [k: string]: unknown
}

interface FinalMessage {
  content?: ContentBlock[]
  stop_reason?: string | null
  usage?: unknown
}

interface MessageStreamLike extends AsyncIterable<StreamEvent> {
  finalMessage(): Promise<FinalMessage>
}

export interface AnthropicLike {
  messages: {
    stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }): MessageStreamLike
  }
}

export interface MessageParam {
  role: 'user' | 'assistant'
  content: unknown
}

// ── Tool contracts ──

/** A model-facing client tool definition (structurally an Anthropic.Tool). */
export interface ToolDef {
  name: string
  description: string
  input_schema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
}

/** An Anthropic server tool spec (e.g. web_search) — passed through in `tools`. */
export interface ServerToolSpec {
  type: string
  name: string
  [k: string]: unknown
}

/** An image a tool hands the model alongside its text (base64, no data: prefix). */
export interface ToolResultImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp'
  data: string
}

/** Result of executing one client tool. `content` is the model-facing text; `meta`
 *  is structured data the UI renders in the step card. `images` reach the model only:
 *  they are mapped into the tool_result blocks and never into events, meta or the
 *  conversation doc (a screenshot per step would bloat every replicated copy). */
export interface ToolResult {
  content: string
  isError?: boolean
  meta?: unknown
  images?: ToolResultImage[]
}

/** Per-call context the loop hands an executor. */
export interface ToolCallContext {
  /** The call belongs to a round whose tools were cut off before they returned (a
   *  resumed run re-executes them): the executor decides what is safe to repeat. */
  resumed?: boolean
}

export type ToolExecutor = (
  name: string,
  input: Record<string, unknown>,
  toolUseId: string,
  ctx?: ToolCallContext
) => Promise<ToolResult>

/**
 * Tools that act on shared app state in an order the model relies on — the active
 * screen, the layout, wires, trades. A round's other calls run concurrently; one of
 * these is a barrier: everything before it finishes first, everything after it starts
 * after it (create_screen then three create_widget calls must land the widgets on the
 * NEW screen).
 */
export const COPILOT_SERIAL_TOOLS: ReadonlySet<string> = new Set([
  'place_order',
  'close_position',
  'create_screen',
  'switch_screen',
  'arrange_widgets',
  'link_widgets',
  // The app group acts on the app the user is LOOKING at: "open settings, then switch
  // screen" must happen in that order, and two view changes must not race.
  ...APP_SERIAL_TOOLS
])

/** One web search result surfaced in the timeline. */
export interface SearchResult {
  title: string
  url: string
}

// ── Events the loop emits (the UI maps these onto its timeline) ──

export type LoopEvent =
  | { kind: 'thinking-start', blockKey: string }
  | { kind: 'thinking-delta', blockKey: string, delta: string }
  | { kind: 'thinking-stop', blockKey: string }
  | { kind: 'text-start', blockKey: string }
  | { kind: 'text-delta', blockKey: string, delta: string }
  | { kind: 'text-stop', blockKey: string }
  | { kind: 'search-start', toolUseId: string, query?: string }
  | { kind: 'search-result', toolUseId: string, query?: string, results: SearchResult[], error?: string }
  | { kind: 'tool-start', toolUseId: string, name: string }
  | { kind: 'tool-run', toolUseId: string, name: string, input: Record<string, unknown> }
  | { kind: 'tool-result', toolUseId: string, name: string, result: ToolResult }
  | { kind: 'refusal', explanation?: string }

export interface CopilotLoopOptions {
  client: AnthropicLike
  model: string
  maxTokens: number
  /** Anthropic `thinking` config (adaptive + display). */
  thinking?: Record<string, unknown>
  /** Anthropic `output_config` (effort). */
  outputConfig?: Record<string, unknown>
  /** Cache-controlled system blocks (from cachedSystem()). */
  system: unknown
  /** The full conversation so far, in Anthropic message-param shape. The loop
   *  appends assistant/tool_result turns to a copy; the caller's array is untouched. */
  messages: MessageParam[]
  /** Server tools (web_search) + client tool defs, merged into the request. */
  serverTools: ServerToolSpec[]
  clientTools: ToolDef[]
  /** Runs a client tool and returns its result. */
  executeTool: ToolExecutor
  /** Live step events for the timeline. */
  onEvent: (ev: LoopEvent) => void
  /** Per-turn token usage (tool turns included — they're billed too). */
  onUsage?: (turnUsage: TokenUsage) => void
  /** Hard cap on assistant turns. */
  maxRounds?: number
  /** The cap once the turn calls the `phone` tool (pending resumed calls included):
   *  operating a device is many small look-and-tap rounds. Never lowers maxRounds. */
  phoneMaxRounds?: number
  signal?: AbortSignal
  /**
   * Round boundary: fired after a round's assistant content (and any tool results)
   * have been appended to the transcript and BEFORE the next model call. The array is
   * the loop's own working copy at that instant — a caller that wants to resume this
   * exact conversation later (the durable run checkpoint) snapshots it here. Not
   * fired after the final round: nothing follows it to resume from.
   */
  onRound?: (transcript: MessageParam[], round: number) => void
  /**
   * Fired after a round's assistant message (with its tool_use blocks) is appended and
   * BEFORE its tools run. A caller whose tools can run for minutes (a crew) snapshots
   * here, so a resume re-executes the pending tools instead of regenerating the round.
   */
  onToolsStart?: (transcript: MessageParam[], toolNames: string[]) => void
  /** Fired once, on the first stream event of the first model call. */
  onFirstByte?: () => void
  /** Barrier tools (see COPILOT_SERIAL_TOOLS); defaults to that set. */
  serialTools?: ReadonlySet<string>
}

interface ToolUseBlock {
  id?: string
  name?: string
  input?: Record<string, unknown>
}

type ToolResultBlock =
  | { type: 'text', text: string }
  | { type: 'image', source: { type: 'base64', media_type: string, data: string } }
type ToolResultParam = { type: 'tool_result', tool_use_id: string | undefined, content: string | ToolResultBlock[], is_error?: boolean }

/** The API's tool_result content: plain text, or text + images when a tool saw something. */
export function toolResultContent(result: ToolResult): string | ToolResultBlock[] {
  if (!result.images?.length) return result.content
  return [
    { type: 'text', text: result.content },
    ...result.images.map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.mediaType, data: img.data } }))
  ]
}

/**
 * Run one round's tool calls: concurrently, except that a serial tool is a barrier.
 * Results come back in the order the model asked for them (the API matches them by id,
 * but a stable order keeps transcripts and tests deterministic).
 */
async function runToolCalls(
  toolUses: ToolUseBlock[],
  opts: Pick<CopilotLoopOptions, 'executeTool' | 'onEvent' | 'serialTools' | 'signal'>,
  ctx: ToolCallContext | undefined
): Promise<ToolResultParam[]> {
  const serial = opts.serialTools ?? COPILOT_SERIAL_TOOLS
  const results: ToolResultParam[] = new Array(toolUses.length)
  const runOne = async (tu: ToolUseBlock, i: number) => {
    const name = tu.name ?? ''
    const input = (tu.input ?? {}) as Record<string, unknown>
    opts.onEvent({ kind: 'tool-run', toolUseId: tu.id ?? '', name, input })
    let result: ToolResult
    try {
      result = ctx ? await opts.executeTool(name, input, tu.id ?? '', ctx) : await opts.executeTool(name, input, tu.id ?? '')
    } catch (e) {
      result = { content: `Tool error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
    // A result that came back while the run was being stopped is not recorded: the round
    // in flight when a run ends is the one a resume regenerates (or, for a crew,
    // re-executes from its checkpoint). Recording "the crew was interrupted" as a
    // finished step would hand THAT to the director instead of the crew's real reports.
    if (opts.signal?.aborted) throw new Error('Copilot run aborted')
    // Images go to the model only — the event (timeline, persisted conversation,
    // checkpoint) carries the text.
    const { images: _images, ...recorded } = result
    opts.onEvent({ kind: 'tool-result', toolUseId: tu.id ?? '', name, result: recorded })
    results[i] = { type: 'tool_result', tool_use_id: tu.id, content: toolResultContent(result), is_error: result.isError }
  }
  let batch: Array<Promise<void>> = []
  for (let i = 0; i < toolUses.length; i++) {
    const tu = toolUses[i]!
    if (serial.has(tu.name ?? '')) {
      await Promise.all(batch)
      batch = []
      await runOne(tu, i)
    } else {
      batch.push(runOne(tu, i))
    }
  }
  await Promise.all(batch)
  return results
}

/** Parse a web_search_tool_result block's content into a flat result list. */
function parseSearchResults(block: ContentBlock): { results: SearchResult[], error?: string } {
  const content = block.content
  // Error results arrive as a single object with an error_code.
  if (content && !Array.isArray(content) && typeof content === 'object') {
    const err = (content as Record<string, unknown>).error_code
    if (err) return { results: [], error: String(err) }
  }
  const items = Array.isArray(content) ? content : []
  const results: SearchResult[] = []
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
 * Drive the Copilot conversation to completion, streaming steps via onEvent.
 *
 * Per round: stream a turn (painting thinking/text deltas and detecting tool/search
 * starts), read the final message, then decide by stop_reason:
 *   - the turn requested CLIENT tools → execute them, push tool_result, continue
 *   - stop_reason 'pause_turn' (server-tool loop paused) → echo content, continue
 *   - stop_reason 'refusal' → emit refusal, stop
 *   - otherwise (end_turn / max_tokens) → done
 */
/**
 * The request's copy of `messages`, with a cache breakpoint on the last content block.
 *
 * Every round re-sends the whole conversation, tool results included. Only the system
 * prompt was cached, so a turn that read a large widget in chunks (read_widget, 60k
 * chars per chunk) paid for every earlier chunk again, in full, on each later round —
 * one five-chunk read of a 300k-char widget measured 380k input tokens. Marking the
 * newest block caches the prefix up to it, so the next round reads it back at the
 * cached rate. One breakpoint plus the system's stays well under the API's four.
 *
 * A copy: the stored transcript (checkpoints, history) never carries cache_control.
 */
export function withRollingCacheBreakpoint(messages: MessageParam[]): MessageParam[] {
  const last = messages.at(-1)
  if (!last) return messages
  const content = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }]
    : [...(last.content as Array<Record<string, unknown>>)]
  const tail = content.at(-1)
  if (!tail || (typeof tail.text === 'string' && !tail.text)) return messages
  content[content.length - 1] = { ...tail, cache_control: { type: 'ephemeral' } }
  return [...messages.slice(0, -1), { ...last, content } as MessageParam]
}

/** The tool_use blocks of a trailing assistant turn that has no results yet. */
export function pendingToolUses(messages: MessageParam[]): ToolUseBlock[] {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return []
  return (last.content as ContentBlock[]).filter((b) => b.type === 'tool_use') as ToolUseBlock[]
}

export async function runCopilotAgentLoop(opts: CopilotLoopOptions): Promise<void> {
  const messages: MessageParam[] = [...opts.messages]
  let maxRounds = opts.maxRounds ?? 12
  const usesPhone = (uses: Array<{ name?: string }>) => {
    if (opts.phoneMaxRounds && uses.some((u) => u.name === 'phone')) maxRounds = Math.max(maxRounds, opts.phoneMaxRounds)
  }
  const tools = [...opts.serverTools, ...opts.clientTools]
  let sawFirstByte = false

  // A transcript that ENDS on an assistant tool_use turn is a round whose tools were cut
  // off (a resumed run checkpointed at onToolsStart). Run those tools first — the
  // executor is told they are resumed — then carry on as if the round had completed.
  const pending = pendingToolUses(messages)
  if (pending.length) {
    usesPhone(pending)
    if (opts.signal?.aborted) throw new Error('Copilot run aborted')
    const results = await runToolCalls(pending, opts, { resumed: true })
    messages.push({ role: 'user', content: results })
    opts.onRound?.(messages, 0)
  }

  for (let round = 0; round < maxRounds; round++) {
    if (opts.signal?.aborted) throw new Error('Copilot run aborted')

    const stream = opts.client.messages.stream(
      {
        model: opts.model,
        max_tokens: opts.maxTokens,
        ...(opts.thinking ? { thinking: opts.thinking } : {}),
        ...(opts.outputConfig ? { output_config: opts.outputConfig } : {}),
        system: opts.system,
        messages: withRollingCacheBreakpoint(messages),
        ...(tools.length ? { tools } : {})
      },
      opts.signal ? { signal: opts.signal } : undefined
    )

    // Track live blocks by stream index so deltas find their step. Keyed per round
    // so indices from different turns never collide.
    const blockTypes = new Map<number, string>()
    const searchesEmitted = new Set<string>()
    const key = (index: number | undefined) => `${round}:${index ?? -1}`

    for await (const ev of stream) {
      if (!sawFirstByte) {
        sawFirstByte = true
        opts.onFirstByte?.()
      }
      if (ev.type === 'content_block_start' && ev.content_block) {
        const b = ev.content_block
        blockTypes.set(ev.index ?? -1, b.type)
        if (b.type === 'thinking') opts.onEvent({ kind: 'thinking-start', blockKey: key(ev.index) })
        else if (b.type === 'text') opts.onEvent({ kind: 'text-start', blockKey: key(ev.index) })
        else if (b.type === 'tool_use' && b.id && b.name) opts.onEvent({ kind: 'tool-start', toolUseId: b.id, name: b.name })
        else if (b.type === 'server_tool_use' && b.id) {
          const q = (b.input as Record<string, unknown> | undefined)?.query
          opts.onEvent({ kind: 'search-start', toolUseId: b.id, query: typeof q === 'string' ? q : undefined })
        } else if (b.type === 'web_search_tool_result' && b.tool_use_id) {
          const parsed = parseSearchResults(b)
          searchesEmitted.add(b.tool_use_id)
          opts.onEvent({ kind: 'search-result', toolUseId: b.tool_use_id, results: parsed.results, error: parsed.error })
        }
      } else if (ev.type === 'content_block_delta' && ev.delta) {
        const t = blockTypes.get(ev.index ?? -1)
        if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
          opts.onEvent({ kind: 'thinking-delta', blockKey: key(ev.index), delta: ev.delta.thinking })
        } else if (ev.delta.type === 'text_delta' && ev.delta.text) {
          opts.onEvent({ kind: 'text-delta', blockKey: key(ev.index), delta: ev.delta.text })
        } else void t
      } else if (ev.type === 'content_block_stop') {
        const t = blockTypes.get(ev.index ?? -1)
        if (t === 'thinking') opts.onEvent({ kind: 'thinking-stop', blockKey: key(ev.index) })
        else if (t === 'text') opts.onEvent({ kind: 'text-stop', blockKey: key(ev.index) })
      }
    }

    const msg = await stream.finalMessage()
    const usage = usageFromMessage(msg)
    if (usage) opts.onUsage?.(usage)

    const content = Array.isArray(msg.content) ? msg.content : []

    // Reconcile any web_search results not already emitted from the live stream
    // (belt-and-suspenders: some transports deliver result content only at turn end).
    for (const b of content) {
      if (b.type === 'web_search_tool_result' && b.tool_use_id && !searchesEmitted.has(b.tool_use_id)) {
        const parsed = parseSearchResults(b)
        opts.onEvent({ kind: 'search-result', toolUseId: b.tool_use_id, results: parsed.results, error: parsed.error })
      }
    }

    if (msg.stop_reason === 'refusal') {
      const text = content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim()
      opts.onEvent({ kind: 'refusal', explanation: text || undefined })
      return
    }

    const toolUses = content.filter((b) => b.type === 'tool_use')

    if (toolUses.length) {
      usesPhone(toolUses as Array<{ name?: string }>)
      // Echo the assistant content (thinking + server results + tool_use) verbatim,
      // then run each client tool and feed the results back.
      messages.push({ role: 'assistant', content })
      opts.onToolsStart?.(messages, toolUses.map((tu) => tu.name ?? ''))
      const results = await runToolCalls(toolUses, opts, undefined)
      messages.push({ role: 'user', content: results })
      opts.onRound?.(messages, round + 1)
      continue
    }

    if (msg.stop_reason === 'pause_turn') {
      // The server-tool loop hit its per-turn cap; resend the assistant content to
      // resume (no user turn — the API detects the trailing server_tool_use).
      messages.push({ role: 'assistant', content })
      opts.onRound?.(messages, round + 1)
      continue
    }

    // end_turn / max_tokens / stop_sequence — the assistant is done.
    if (msg.stop_reason === 'max_tokens' && !content.some((b) => b.type === 'text' && (b.text ?? '').trim())) {
      // The whole output budget went to thinking/tool blocks and the turn carries no
      // answer at all. Silently returning here painted a turn that "thinks" then goes
      // blank; surface it as an error the UI can show and the user can retry.
      throw new Error('The model ran out of output tokens before writing an answer. Add credits or lower the reasoning depth, then retry.')
    }
    return
  }
}
