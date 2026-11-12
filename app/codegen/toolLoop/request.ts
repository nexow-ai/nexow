// What a widget turn sends: the request's cache prefix (shared with its pre-warm), the
// cache breakpoints on its messages, and notes appended to the current user turn.
// Re-exported by ~/codegen/widgetToolLoop.

import { FAST_MODE_BETA, cachedSystem, isAlwaysThinkingModel, normalizeEffort, normalizeThinking, serverFallbackParams } from '../config'
// Armed per-call rather than listed in WIDGET_CHAT_TOOLS — see apiSpecTool.
import { WRITE_API_SPEC_TOOL } from '~/codegen/apiSpecTool'
import type { MessageParam, ServerToolSpec, ToolDef } from './types'

/** Add `note` to the end of the conversation's last user message (string or blocks). A
 *  trailing assistant message (a pause_turn resume) is left alone. Pure — returns a copy. */
export function appendResumeNote(messages: MessageParam[], note: string): MessageParam[] {
  const text = note.trim()
  if (!text || !messages.length) return messages
  const last = messages[messages.length - 1]!
  if (last.role !== 'user') return messages
  const content: unknown[] = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }]
    : Array.isArray(last.content) ? [...last.content] : [last.content]
  content.push({ type: 'text', text })
  return [...messages.slice(0, -1), { ...last, content }]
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
export function withCacheBreakpoint(messages: MessageParam[]): MessageParam[] {
  if (!messages.length) return messages
  const trimmed = withinBreakpointBudget(messages)
  const last = trimmed[trimmed.length - 1]!
  const blocks: unknown[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : Array.isArray(last.content)
        ? [...last.content]
        : [last.content]
  // Nothing to mark — but still hand back the BUDGETED list, not the original.
  if (!blocks.length) return trimmed
  const lastBlock = blocks[blocks.length - 1] as Record<string, unknown>
  blocks[blocks.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
  return [...trimmed.slice(0, -1), { ...last, content: blocks }]
}

/**
 * How many cache breakpoints a message list may carry BEFORE this module adds the
 * tail one.
 *
 * Anthropic allows 4 per request and `cachedSystem` already spends one on the contract,
 * so three are left: the current turn's stable context block (marked by the caller that
 * built it — see buildChatTurnParts), the tail this module adds, and one spare. A
 * request that exceeds the limit is rejected outright, so the budget is enforced here
 * rather than trusted: `messages` arrives over HTTP from the browser, and a turn that
 * 400s because a client sent one marker too many is a turn the user cannot send at all.
 */
const MAX_INBOUND_BREAKPOINTS = 2

/**
 * Drop cache markers past the budget, keeping the EARLIEST — they sit at the front of
 * the prefix, which is exactly the span worth reusing across turns — and NORMALIZE the
 * ones that survive.
 *
 * The normalization is the half that is about money rather than validity. `cache_control`
 * takes an optional `ttl`, and the two values are priced differently on the write: the
 * default 5-minute entry bills at 1.25x input, a `"1h"` entry at 2x. `creditsFor` has one
 * cache-write rate and charges the user 1.25x either way, so a body that arrives from the
 * browser asking for `ttl: "1h"` would spend the OPERATOR's key at the higher rate and
 * bill the difference to nobody. Rewriting every kept marker to the bare ephemeral form
 * makes what we pay match what we charge, whatever the client sent.
 */
function withinBreakpointBudget(messages: MessageParam[]): MessageParam[] {
  let seen = 0
  let trimmedAny = false
  const out = messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    let changed = false
    const blocks = m.content.map((block) => {
      const b = block as Record<string, unknown> | null
      if (!b || typeof b !== 'object' || !b.cache_control) return block
      if (++seen > MAX_INBOUND_BREAKPOINTS) {
        changed = true
        const { cache_control: _dropped, ...rest } = b
        return rest
      }
      const cc = b.cache_control as Record<string, unknown>
      // Already the plain 5-minute form — leave the object identity alone.
      if (cc && cc.type === 'ephemeral' && cc.ttl === undefined) return block
      changed = true
      return { ...b, cache_control: { type: 'ephemeral' } }
    })
    if (!changed) return m
    trimmedAny = true
    return { ...m, content: blocks }
  })
  return trimmedAny ? out : messages
}

/**
 * The fields of a widget turn's request that make up its cache prefix — model,
 * thinking, effort, system and tools — for the turn itself (runWidgetToolLoop) AND for
 * its pre-warm, so the two cannot drift: a pre-warm that differs in one byte here
 * writes a cache entry the turn never reads. Model-aware: Haiku 4.5 takes a fixed
 * thinking budget and rejects `effort`.
 */
export function widgetRequestBase(opts: {
  model: string
  thinking?: boolean
  effort?: string
  speed?: 'fast'
  system: string
  tools: ToolDef[]
  serverTools?: ServerToolSpec[]
  /** Offer write_api_spec (the caller can persist a spec — see apiSpecTool). */
  apiSpec?: boolean
}) {
  const thinking = normalizeThinking(opts.thinking, opts.model)
  // Where thinking cannot be switched off, "reasoning off" means "think as little as
  // possible": effort low, which is also what keeps its first token quick.
  const effort = normalizeEffort(opts.effort ?? (!opts.thinking && isAlwaysThinkingModel(opts.model) ? 'low' : undefined), opts.model)
  const clientTools = opts.apiSpec ? [...opts.tools, WRITE_API_SPEC_TOOL as ToolDef] : opts.tools
  const tools: (ToolDef | ServerToolSpec)[] = opts.serverTools?.length ? [...opts.serverTools, ...clientTools] : clientTools
  // A declined turn is re-run on the fallback model inside the same call, where the model
  // takes it (see serverFallbackParams). Not part of the cache key, but sent on the pre-warm
  // too, so the turn and its pre-warm stay one request shape on one endpoint.
  const fallback = serverFallbackParams(opts.model)
  const betas = [...(opts.speed === 'fast' ? [FAST_MODE_BETA] : []), ...(fallback.betas ?? [])]
  return {
    model: opts.model,
    ...(thinking ? { thinking } : {}),
    ...(effort ? { output_config: { effort } } : {}),
    // Cache the static contract prefix so rounds 2..N of the loop reuse it.
    system: cachedSystem(opts.system),
    ...(tools.length ? { tools } : {}),
    // Fast mode: the beta endpoint only (see widgetMessagesApi). Part of the cache key —
    // a turn at one speed never reads an entry written at the other.
    ...(opts.speed === 'fast' ? { speed: 'fast' as const } : {}),
    ...(fallback.fallbacks ? { fallbacks: fallback.fallbacks } : {}),
    ...(betas.length ? { betas } : {})
  }
}

/** The messages API a request built by widgetRequestBase must go to: the beta one when it
 *  carries `betas` (fast mode, the refusal fallback), which the plain endpoint would reject
 *  as a body field. */
export function widgetMessagesApi<T extends { messages: unknown; beta?: { messages: unknown } }>(
  client: T,
  base: { betas?: string[] }
): T['messages'] {
  if (!base.betas) return client.messages
  if (!client.beta) throw new Error(`This client has no beta messages API, which ${base.betas.join(', ')} requires.`)
  return client.beta.messages as T['messages']
}

/**
 * A pre-warm for a widget chat turn: the turn's own prefix (widgetRequestBase) plus its
 * leading stable context block, with `max_tokens: 0` — the API runs only the prefill,
 * writes the cache at the block's breakpoint and returns; no output is generated or
 * billed. Measured on a ~60k-token prefix: first token 7.1 s cold, 0.9-1.3 s warm.
 * Must be sent non-streaming (the API rejects `max_tokens: 0` with `stream: true`).
 */
export function widgetPrewarmRequest(base: ReturnType<typeof widgetRequestBase>, stable: string) {
  return {
    ...base,
    max_tokens: 0,
    messages: [
      // Byte-identical to the leading block useWidgetChat sends — breakpoint included.
      { role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
      // A placeholder after the breakpoint: read during prefill, never answered.
      { role: 'user', content: 'warmup' }
    ]
  }
}
