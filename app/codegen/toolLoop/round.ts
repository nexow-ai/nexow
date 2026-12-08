// One model round of a widget turn: stream it, put the file being written on the stage,
// guard against truncated or refused output, and dispatch the round's tool calls.

import { CodegenOutputTruncatedError } from '../credits'
import { usageFromMessage } from '../usage'
import { widgetMessagesApi, withCacheBreakpoint } from './request'
import { emitSearches, jsonStringReader } from './toolInput'
import { executeOne } from './dispatch'
import { armVerifier } from './verifier'
import { SUBAGENT_MAX_TOKENS } from './limits'
import { MODULE_MAX_LINES } from '../granularity'
import type { LoopRun } from './run'
import type { ToolResultBlock } from './types'

/**
 * Coalesce appends until this many characters are pending — or WIDGET_CODE_FLUSH_MS
 * has passed, whichever comes first.
 *
 * The deltas land far faster than a frame (the consumer re-renders on a 90 ms
 * throttle), so one record per SDK event is ~2500 records nobody can see the
 * difference between. But 512 characters is ~10 lines, which at model speed is
 * 1-2 s between updates: size alone made the stage lurch in lumps. The time bound
 * keeps it moving line by line and still caps the record rate.
 */
const WIDGET_CODE_CHUNK_CHARS = 512
const WIDGET_CODE_FLUSH_MS = 60

/** The reply when the model's safety checks declined the turn and said nothing. */
export const REFUSAL_REPLY = "The model's safety checks declined this request, so nothing was built or changed. If that seems wrong, try describing the widget differently."

/** One model round: stream a turn, surface its activity, and — on a tool turn —
 *  execute every call CONCURRENTLY and append the results. `repair` rounds keep the
 *  settled reply, and write their prose to the verifier's log. */
export async function runRound(loop: LoopRun, repair = false): Promise<'tools' | 'pause' | 'final'> {
  const { opts, base, depth, isChat, searchesEmitted } = loop
  const round = ++loop.roundNo
  loop.roundAgents = new Map()
  // The reply the user reads says what was built. A repair round's prose says what it just
  // fixed ("I removed the fallback"), which is no summary of the build, and asking the model
  // not to write it was tried: it writes it anyway. So once a reply has settled, a repair
  // never replaces it.
  const keepReply = repair && Boolean(loop.lastTurnText)
  const stream = widgetMessagesApi(opts.client, base).stream(
    {
      ...base,
      max_tokens: opts.maxTokens,
      // Cache the growing conversation too — see withCacheBreakpoint.
      messages: withCacheBreakpoint(loop.messages)
    },
    opts.signal ? { signal: opts.signal } : undefined
  )

  let turnText = ''
  let sawText = false
  let sawThinking = false
  let sawWidgetCode = false
  if (depth === 0 && opts.timer) {
    const timer = opts.timer
    stream.on('streamEvent', () => timer.mark('firstByte'))
    stream.on('text', () => timer.mark('firstText'))
  }
  stream.on('thinking', (delta) => {
    if (!sawThinking) {
      sawThinking = true
      opts.onPhase?.('thinking')
      if (loop.thoughtBefore) opts.onThinking?.('\n\n')
      loop.thoughtBefore = true
    }
    opts.onThinking?.(delta)
  })
  stream.on('text', (delta) => {
    if (!sawText) {
      sawText = true
      opts.onPhase?.('writing')
      // Only when there is no settled reply to keep (see `keepReply`).
      if (repair && !keepReply) opts.onTurnBoundary?.()
    }
    turnText += delta
    // What a repair says about itself is the verifier's log, not the reply.
    if (keepReply) opts.onAgentLog?.({ id: 'verifier', kind: 'text', d: delta })
    else opts.onDelta(delta)
  })
  // How much of the module the consumer has already been sent, and what has not
  // been flushed yet. Both are per-ROUND: a repair round rewrites the module from
  // scratch, so its first record must reset the consumer's buffer rather than
  // append to the previous round's source.
  let emittedCode = ''
  let pendingCode = ''
  let lastFlush = 0
  const flushCode = () => {
    if (!pendingCode) return
    opts.onWidgetCodeDelta?.({ append: pendingCode })
    pendingCode = ''
    lastFlush = Date.now()
  }
  /** Put the file being written on the stage — a patch, never the whole snapshot. */
  const showCode = (code: string, path: string | null) => {
    if (code === emittedCode) return
    if (!sawWidgetCode) {
      sawWidgetCode = true
      opts.onPhase?.('writing')
    }
    if (emittedCode && code.startsWith(emittedCode)) {
      pendingCode += code.slice(emittedCode.length)
      emittedCode = code
      if (pendingCode.length >= WIDGET_CODE_CHUNK_CHARS || Date.now() - lastFlush >= WIDGET_CODE_FLUSH_MS) flushCode()
      return
    }
    pendingCode = ''
    emittedCode = code
    lastFlush = Date.now()
    opts.onWidgetCodeDelta?.(path ? { replace: code, path } : { replace: code })
  }
  // Each content block's raw input JSON, by block index (also for invalidToolInput),
  // and readers for the file the open block is writing.
  //
  // Decoded from the RAW deltas, not the SDK's `inputJson` snapshot: its partial-JSON
  // parser drops an unterminated string entirely, so `snapshot.content` only appeared
  // once the model had closed the string — the whole file at once, after every line of
  // it had already been generated. Only write_file / write_widget stream to the stage;
  // edit_file's snippet would replace the stage's whole module with a fragment.
  const rawInput: string[] = []
  let live: { index: number; source: (raw: string) => string | null; path: (raw: string) => string | null } | null = null
  stream.on('streamEvent', (ev) => {
    opts.onActivity?.()
    if (typeof ev.index !== 'number') return
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
      const key = ev.content_block.name === 'write_file' ? 'content' : ev.content_block.name === 'write_widget' ? 'code' : null
      live = key ? { index: ev.index, source: jsonStringReader(key), path: jsonStringReader('path') } : null
      // A new file opens with a replace, after the previous one's tail is out.
      flushCode()
      emittedCode = ''
      return
    }
    if (ev.type !== 'content_block_delta' || ev.delta?.type !== 'input_json_delta') return
    const raw = (rawInput[ev.index] ?? '') + (ev.delta.partial_json ?? '')
    rawInput[ev.index] = raw
    if (live?.index !== ev.index) return
    const code = live.source(raw)
    if (code) showCode(code, live.path(raw))
  })
  const msg = await stream.finalMessage()
  // The tail is below the coalescing threshold by definition — flush it before the
  // round settles, so the stage shows the closing lines rather than stopping short.
  flushCode()
  const turnUsage = usageFromMessage(msg)
  if (turnUsage) opts.onUsage?.(turnUsage, { round })
  if (!keepReply && (turnText || !repair)) loop.lastTurnText = turnText

  const content = Array.isArray(msg.content) ? msg.content : []
  // Surface any web searches this turn ran (server tool — resolves in-turn).
  emitSearches(content, searchesEmitted, opts)

  const toolUses = content.filter((b) => b.type === 'tool_use')

  // ── Output-cap guard ────────────────────────────────────────────────────
  // A turn that ran out of output budget mid-answer must never be allowed to
  // produce code. The SDK accumulates tool input with a TOLERANT partial-JSON
  // parser, so `write_widget` still arrives as a well-formed { code: string } —
  // with the module cut off mid-statement. Executing it commits a version that
  // never worked, and `affordableMaxTokens` clamps max_tokens to the balance, so
  // a low-balance account truncates at the same character on every retry.
  //
  // One-shot mode carries the same hazard through a different channel: there the
  // MODULE IS THE PROSE, so truncated text is a truncated module. Chat mode with
  // prose and no tool call is the one safe case — the answer is merely short, and
  // nothing is persisted from it — so it is deliberately allowed through.
  //
  // In chat mode only the LAST block can be cut: every tool call before it closed. So once a
  // turn, with a real output budget (not one the balance clamped), the cut call is handed back
  // to the model as an error and the rest run: one oversized write_file used to fail the whole
  // turn. A durable build (opts.slice) keeps its own path: it hands the cut step to the next
  // slice and escalates on repeats (server/widgetBuild/slicePolicy), which this would double.
  let cut: (typeof content)[number] | null = null
  if (msg.stop_reason === 'max_tokens' && (toolUses.length > 0 || !isChat)) {
    const last = content.at(-1)
    if (!isChat || opts.slice || last?.type !== 'tool_use' || loop.truncationRecovered || opts.maxTokens < SUBAGENT_MAX_TOKENS) {
      throw new CodegenOutputTruncatedError(Boolean(turnText) || toolUses.length > 0)
    }
    loop.truncationRecovered = true
    cut = last
  }
  // A refusal can cut a tool_use off mid-input (eager streaming hands it over
  // unvalidated) — never run that turn's tools. Reaching here means every model in the
  // chain declined (the server-side fallback retries only some categories). Ending on
  // nothing reads as a hang or a bug, so the reply says what happened.
  if (msg.stop_reason === 'refusal') {
    if (!turnText.trim() && !keepReply) {
      opts.onDelta(REFUSAL_REPLY)
      loop.lastTurnText = REFUSAL_REPLY
    }
    return 'final'
  }

  if (!toolUses.length) {
    // The server-tool loop hit its per-turn cap mid-turn: resend the assistant
    // content to resume (no user turn — the API detects the trailing server tool).
    if (msg.stop_reason === 'pause_turn') {
      loop.messages.push({ role: 'assistant', content })
      return 'pause'
    }
    return 'final' // final turn — pure code / answer
  }

  // Tool turn: echo the assistant content (thinking + server results + tool_use)
  // back, then the tool results, and continue. The calls are independent reads
  // (doc fetches, endpoint probes), so they run CONCURRENTLY — a round asking for
  // three probes costs one probe's latency, not three. Result order mirrors the
  // tool_use block order either way.
  opts.onPhase?.('reading-docs')
  // The cut call goes back without its fragment: tens of thousands of tokens of half a file
  // would ride along in every later round for nothing.
  loop.messages.push({ role: 'assistant', content: cut ? content.map((b) => b === cut ? { ...b, input: cutInput(b.input) } : b) : content })
  loop.teamWidth = Math.max(1, toolUses.filter((tu) => tu.name === 'run_agent').length)
  const dispatched = toolUses.map((tu) => tu === cut ? cutOff(loop, tu) : executeOne(loop, tu, rawInput[content.indexOf(tu)]))
  loop.teamWidth = 1
  const results = await Promise.all(dispatched)
  loop.messages.push({ role: 'user', content: results })
  // A changed tree arms (or re-arms) the verifier, which then runs concurrently
  // with the model's next round — usually its prose summary. The executor's
  // snapshot sees every file tool; the write_widget input is the fallback for an
  // executor that has no draft to snapshot.
  armVerifier(loop)
  return 'tools'
}

/** The tool call the output cap cut off: never run (its input is a fragment), answered with
 *  what to do instead, and shown in the transcript like any refused call. */
function cutOff(loop: LoopRun, tu: { id?: string; name?: string; input?: unknown }): Promise<ToolResultBlock> {
  const { opts } = loop
  const name = tu.name ?? ''
  const input = (tu.input ?? {}) as Record<string, unknown>
  const path = typeof input.path === 'string' ? ` (${input.path})` : ''
  const content = `Your output hit the ${opts.maxTokens}-token limit while this ${name} call${path} was being written, so it was cut off and NOT run: nothing changed. Write it again in smaller pieces: split a large file into several modules of at most ~${MODULE_MAX_LINES} lines and write one per call, or grow an existing file with edit_file. The other calls of that message ran normally.`
  opts.onToolStart?.({ id: tu.id, name, input })
  opts.onToolEnd?.({ id: tu.id, name, input, ok: false, result: content, ms: 0 })
  return Promise.resolve({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content })
}

function cutInput(input: unknown): Record<string, unknown> {
  const path = (input as { path?: unknown } | null)?.path
  return typeof path === 'string' ? { path } : {}
}
