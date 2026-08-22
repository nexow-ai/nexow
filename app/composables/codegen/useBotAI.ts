// Client wrapper for bot codegen. Mirrors useWidgetAI but the output
// is a JSON BotSpec, not module source: it reuses the shared streamCompletion
// transport (private/BYOK → api.anthropic.com; platform → /api/bots/generate),
// parses the JSON, and validates it with the SAME validateSpec the runtime uses —
// so a bot can never be saved in a shape the executor would reject.

import { streamCompletion } from '~/composables/codegen/useAnthropicStream'
import { BOT_SYSTEM_PROMPT, buildBotPrompt, BOT_MAX_TOKENS } from '~/codegen/botPrompt'
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { zeroUsage, addUsage, totalTokens, usageForAnswerDisplay, type TokenUsage } from '~/codegen/usage'
import { validateSpec, PROCESSORS, type BotSpec, type ProcessorKind } from '~/bots/contract'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { recordUsage } from '~/composables/account/useUsage'

export interface BotGenResult {
  spec: BotSpec | null
  raw: string
  usage: TokenUsage | null
  error?: string
  /** True when the model declined because the request is out of Tier-1 scope
   *  (private account, trading, unsupported venue) rather than a parse failure. */
  unsupported?: boolean
}

/** Pull the first {...} JSON object out of the model's text, tolerating stray
 *  code fences or surrounding prose. */
function extractJson(text: string): string {
  const cleaned = text.replace(/```(?:json)?/gi, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  return start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned.trim()
}

/** A cloud broker the user has connected (for resolving account specs). */
export interface GenConnection {
  id: string
  provider: string
  accountId?: string | null
}

/** Generate a BotSpec from a natural-language prompt. Never throws for a bad
 *  model response — returns { spec: null, error } so the caller can surface it.
 *  `connections` lets account (Tier-2) specs resolve to a stored cloud broker. */
export async function generateBot(
  prompt: string,
  opts?: {
    signal?: AbortSignal
    connections?: GenConnection[]
    onPhase?: (phase: 'thinking' | 'writing') => void
    onText?: (full: string) => void
  }
): Promise<BotGenResult> {
  const { mode } = useApiKey()
  const model = DEFAULT_CODEGEN_MODEL
  let usage = zeroUsage()

  let sawText = false
  const raw = await streamCompletion({
    model,
    system: BOT_SYSTEM_PROMPT,
    userContent: buildBotPrompt({ prompt }),
    maxTokens: BOT_MAX_TOKENS,
    thinking: false,
    endpoint: '/api/bots/generate',
    body: { prompt },
    onText: (full) => {
      if (!sawText) { sawText = true; opts?.onPhase?.('writing') }
      opts?.onText?.(full)
    },
    onPhase: (p) => { if (p === 'thinking' || p === 'writing') opts?.onPhase?.(p) },
    onUsage: (u) => { usage = addUsage(usage, u) },
    signal: opts?.signal
  })

  const spentUsage = totalTokens(usage) > 0 ? usage : null
  if (spentUsage) {
    void recordUsage({ kind: 'bot', mode: mode.value, model, label: prompt, usage: spentUsage })
  }
  const displayUsage = usageForAnswerDisplay(spentUsage, raw)

  let parsed: unknown
  try {
    parsed = JSON.parse(extractJson(raw))
  } catch {
    return { spec: null, raw, usage: displayUsage ?? null, error: 'The model did not return a valid bot spec.' }
  }
  // The model declined an out-of-scope request (trading, unknown venue) — surface
  // its reason rather than a bogus spec.
  if (parsed && typeof parsed === 'object' && 'unsupported' in parsed) {
    const reason = String((parsed as { unsupported: unknown }).unsupported || '').trim()
    return { spec: null, raw, usage: displayUsage ?? null, unsupported: true, error: reason || 'That isn’t supported yet.' }
  }

  // Account (Tier-2) processors: the model omits the connectionId (it can't know
  // it), so attach the user's stored cloud connection for the chosen provider.
  if (parsed && typeof parsed === 'object') {
    const p = parsed as { processor?: string; source?: Record<string, unknown> }
    const proc = p.processor ? PROCESSORS[p.processor as ProcessorKind] : undefined
    if (proc?.dataKind === 'account' && p.source && typeof p.source === 'object') {
      const provider = String(p.source.provider ?? '')
      const conn = (opts?.connections ?? []).find((c) => c.provider === provider)
      if (!conn) {
        return { spec: null, raw, usage: displayUsage ?? null, unsupported: true, error: `Connect your ${provider || 'broker'} account for cloud use first — see Cloud brokers below.` }
      }
      p.source.connectionId = conn.id
      if (conn.accountId && p.source.account === undefined) p.source.account = conn.accountId
    }
  }

  const result = validateSpec(parsed)
  if (!result.ok) return { spec: null, raw, usage: displayUsage ?? null, error: result.error }
  return { spec: result.spec, raw, usage: displayUsage ?? null }
}
