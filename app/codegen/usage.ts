// Token-usage accounting for AI codegen — the shared vocabulary for how many
// tokens a generation spent. DOM-free and SDK-free so the client composables, the
// shared tool loop AND the Nitro proxy routes all use the same shape (mirrors
// config.ts). Two wire formats meet here:
//
//   - Anthropic's snake_case `message.usage` (usageFromMessage), read wherever a
//     finalMessage() is available (browser client or server client), and
//   - our own camelCase JSON, appended by the platform proxy routes to the end of
//     the text stream behind USAGE_MARKER (encode/splitUsageTrailer) — usage is
//     only known when the stream ends, so it can't travel in a header.

import { estimateTokens } from './aiContext'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  /** Prompt tokens served from the Anthropic prompt cache (cheaper). */
  cacheReadTokens: number
  /** Prompt tokens written to the cache (the contract prefix, first request). */
  cacheWriteTokens: number
  /** What the provider billed for THIS one response, in USD (OpenRouter `usage.cost`,
   *  sent on non-streamed replies). Priced ahead of the tokens when present. Never
   *  summed (addUsage drops it): a mixed total is priced by its tokens instead. */
  costUsd?: number
}

export function zeroUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens
  }
}

/** Every token the generation consumed, whatever the billing rate per bucket.
 *  For CREDIT SETTLE and spend ledgers — not the per-answer chip. A typical
 *  widget/copilot turn re-sends ~100k+ prompt tokens (capability cards, briefs,
 *  the current module); summing them here is why a two-sentence reply used to
 *  read as "120k tokens". */
export function totalTokens(u: TokenUsage): number {
  return u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens
}

/** Tokens the model wrote this turn. Per-answer / per-run UI must use this —
 *  input and cache are the prompt (the context meter), not the answer. */
export function answerTokens(u: TokenUsage | null | undefined): number {
  if (!u) return 0
  const n = u.outputTokens
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/** What the per-answer chip should show: model-reported output when present,
 *  otherwise a char-estimate of the ANSWER text only — never the prompt. */
export function displayAnswerTokens(u: TokenUsage | null | undefined, answerText = ''): number {
  const reported = answerTokens(u)
  if (reported > 0) return reported
  return estimateTokens(answerText.length)
}

/** Usage to stamp on a settled turn. Prefers the model's report (all buckets,
 *  so a context menu can still show in/out/cache). When the API sent nothing,
 *  estimates OUTPUT from the answer text — never from the prompt. */
export function usageForAnswerDisplay(u: TokenUsage | null | undefined, answerText = ''): TokenUsage | undefined {
  if (u && totalTokens(u) > 0) return u
  const est = estimateTokens(answerText.length)
  return est > 0 ? { ...zeroUsage(), outputTokens: est } : undefined
}

const asCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** TokenUsage from an Anthropic message's snake_case `usage`, or null when the
 *  response carried none (a fake/partial message). Unknown fields count as 0. */
export function usageFromMessage(msg: { usage?: unknown } | null | undefined): TokenUsage | null {
  const u = msg?.usage
  if (!u || typeof u !== 'object') return null
  const r = u as Record<string, unknown>
  return {
    inputTokens: asCount(r.input_tokens),
    outputTokens: asCount(r.output_tokens),
    cacheReadTokens: asCount(r.cache_read_input_tokens),
    cacheWriteTokens: asCount(r.cache_creation_input_tokens),
    ...(asCount(r.cost) > 0 ? { costUsd: asCount(r.cost) } : {})
  }
}

/** Validate our own camelCase wire shape (usage trailer / title route JSON). */
export function coerceUsage(v: unknown): TokenUsage | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const usage = {
    inputTokens: asCount(r.inputTokens),
    outputTokens: asCount(r.outputTokens),
    cacheReadTokens: asCount(r.cacheReadTokens),
    cacheWriteTokens: asCount(r.cacheWriteTokens),
    ...(asCount(r.costUsd) > 0 ? { costUsd: asCount(r.costUsd) } : {})
  }
  return totalTokens(usage) > 0 ? usage : null
}

// ─────────────────────────── stream trailer protocol ───────────────────────────
// The platform proxy streams plain text; after the last text byte it appends
// USAGE_MARKER + JSON.stringify(TokenUsage). ASCII "unit separator" — a control
// character that can never appear in generated source — so the client can split
// on it unambiguously. An old/other server that sends no trailer parses as
// usage: null, and everything stays plain text.

export const USAGE_MARKER = '\x1f'

export function encodeUsageTrailer(u: TokenUsage): string {
  return USAGE_MARKER + JSON.stringify(u)
}

/** Split a fully-received stream buffer into visible text + the trailer's usage
 *  (null when absent or malformed — never throws on a bad trailer). */
export function splitUsageTrailer(buffer: string): { text: string; usage: TokenUsage | null } {
  const i = buffer.indexOf(USAGE_MARKER)
  if (i < 0) return { text: buffer, usage: null }
  let usage: TokenUsage | null = null
  try {
    usage = coerceUsage(JSON.parse(buffer.slice(i + 1)))
  } catch {
    // Truncated/garbled trailer — keep the text, drop the accounting.
  }
  return { text: buffer.slice(0, i), usage }
}

/** Compact human token count: 850, 12.4k, 1.2M. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${trimZero((n / 1_000_000).toFixed(1))}M`
  if (n >= 1_000) return `${trimZero((n / 1_000).toFixed(1))}k`
  return String(Math.round(n))
}

/** 'anthropic/claude-opus-5.5' → 'opus-5.5', 'moonshotai/kimi-k2.6' → 'kimi-k2.6' —
 *  enough to tell models apart in a tight row. */
export function shortModel(id: string): string {
  return id.replace(/^[^/:]+\//, '').replace(/^claude-/, '')
}

/** Compact wall-clock for one AI turn: 840ms, 3.2s, 1m 05s. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${trimZero((ms / 1000).toFixed(1))}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return `${mins}m ${String(secs).padStart(2, '0')}s`
}

function trimZero(s: string): string {
  return s.endsWith('.0') ? s.slice(0, -2) : s
}
