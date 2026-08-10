// The codegen contract: the request shape (token cap, thinking config, prompt
// caching) AND the model allow-list/selector — merged into one DOM-free module so
// the client composables, the shared tool loop, and the Nitro routes all agree on
// the cost-sensitive parameters and the set of offered models (no drift).
// (Was app/utils/codegenConfig.ts + app/utils/models.ts; SCALABILITY_FINDINGS #36, #37.)

// ───────────────────────────── request shape ─────────────────────────────

/** Token cap for a widget/link generation, shared by every call site. */
export const CODEGEN_MAX_TOKENS = 64000

/** Models that predate adaptive thinking and `output_config.effort`: they take the
 *  older fixed `budget_tokens` form and REJECT `effort` outright (a hard 400, not a
 *  silent downgrade). Verified against GET /v1/models/<id> → capabilities. */
const PRE_ADAPTIVE_MODELS = new Set(['claude-haiku-4-5'])

/** Whether the model takes adaptive thinking + effort. Unknown ids are assumed to be
 *  current-generation, which is the safe default as the lineup moves forward. */
export function isAdaptiveCodegenModel(model: string): boolean {
  return !PRE_ADAPTIVE_MODELS.has(model)
}

/** Thinking budget for the pre-adaptive models, which need an explicit token count.
 *  Sits well under CODEGEN_MAX_TOKENS, as the API requires. */
export const CODEGEN_THINKING_BUDGET = 8000

/**
 * The smallest output budget worth starting a codegen turn with — what every credit gate
 * passes as `minOutputTokens`, so a hold too small to buy a real answer is refused up
 * front instead of producing one.
 *
 * With thinking on, the turn must afford the reasoning AND an answer: the fixed-budget
 * models 400 outright when max_tokens lands at or under budget_tokens, and the adaptive
 * ones burn a tiny cap entirely on thinking and emit nothing.
 *
 * Lives here because the number was written out by hand at each call site, and the widget
 * build sweep simply forgot to pass one. Where the generate route refused a too-small
 * hold with a 402, the sweep ran the turn at max_tokens: 1, got a single token back, and
 * PERSISTED it — an assistant reply reading "The", billed at thousands of credits, with
 * nothing anywhere to say why.
 */
export function codegenMinOutputTokens(model: string, thinkingOn: boolean): number {
  if (!thinkingOn) return 512
  const budget = isAdaptiveCodegenModel(model) ? 0 : CODEGEN_THINKING_BUDGET
  return Math.max(1024, budget + 256)
}

export type ThinkingConfig =
  | { type: 'adaptive'; display: 'summarized' }
  | { type: 'enabled'; budget_tokens: number }

/**
 * Canonical Anthropic `thinking` config from a boolean flag + the chosen model. The
 * mapping lives here only — it was duplicated in widgetToolLoop and useAnthropicStream
 * and could drift (one passed `thinking: true`, another `{ type: 'adaptive' }`).
 *
 * `display: 'summarized'` is deliberate: on the adaptive models the default is
 * 'omitted', which streams EMPTY thinking blocks — so the model can reason for many
 * seconds with nothing to show, and the widget creator looks frozen. Summarized
 * reasoning lets the UI surface a live "what it's thinking" feed (codegen/activity.ts).
 *
 * The pre-adaptive models take the fixed-budget form instead and have no `display`
 * field; they stream their thinking in full, which the same feed renders fine.
 */
export function normalizeThinking(flag?: boolean, model?: string): ThinkingConfig | undefined {
  if (!flag) return undefined
  if (model && !isAdaptiveCodegenModel(model)) {
    return { type: 'enabled', budget_tokens: CODEGEN_THINKING_BUDGET }
  }
  return { type: 'adaptive', display: 'summarized' }
}

/** Gate `output_config.effort` on the model: the pre-adaptive ones reject it. Generic
 *  so the caller's literal union (the SDK's effort type) survives the round trip. */
export function normalizeEffort<T extends string>(effort?: T, model?: string): T | undefined {
  if (!effort) return undefined
  if (model && !isAdaptiveCodegenModel(model)) return undefined
  return effort
}

/**
 * Wrap a system prompt as a cache-controlled content block so Anthropic prompt
 * caching reuses the static ~10KB contract prefix across the tool loop's rounds
 * (re-sent up to 4× per generation) and across back-to-back generations within the
 * cache TTL, instead of re-billing it every request (#37). Safe everywhere: a
 * cache miss simply bills as normal.
 */
export function cachedSystem(system: string) {
  return [{ type: 'text' as const, text: system, cache_control: { type: 'ephemeral' as const } }]
}

// ───────────────────────────── model contract ────────────────────────────
// Lists the Claude models the user can pick for widget/link generation in private
// mode, shared between the settings UI and the AI composables. Note: auto-naming
// (titleContract) always uses a small/fast model regardless of this choice — the
// selector only governs the heavier codegen calls.

export interface CodegenModel {
  /** The exact Anthropic model id sent to the API. */
  id: string
  label: string
  /** Short one-liner describing the speed/capability trade-off. */
  hint: string
}

/** UI order runs most-capable → fastest. */
export const CODEGEN_MODELS: CodegenModel[] = [
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', hint: 'Most capable — best for complex widgets' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'Faster and cheaper, still strong' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', hint: 'Fastest and most economical' }
]

// Sonnet is the default: it balances capability and cost for most widgets, so
// new users aren't billed at Opus rates until they opt into it.
export const DEFAULT_CODEGEN_MODEL = 'claude-sonnet-4-6'

/** Whether an id is one we offer — guards persisted/user-supplied values. */
export function isCodegenModel(id: string): boolean {
  return CODEGEN_MODELS.some((m) => m.id === id)
}
