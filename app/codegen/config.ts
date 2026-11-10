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

/** Models whose thinking cannot be switched off — `thinking: {type: "disabled"}` is a 400
 *  there, and a request that leaves `thinking` out still thinks (adaptive, at the model's
 *  default effort). "Reasoning off" maps to effort `low` on these instead (see
 *  widgetRequestBase and quietThinkingParams). */
const ALWAYS_THINKING_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5'])

export function isAlwaysThinkingModel(model: string): boolean {
  return ALWAYS_THINKING_MODELS.has(model)
}

/**
 * The request fields for a call meant to run WITHOUT thinking — a routing pick, a summary —
 * on whichever model it lands on. Older models need nothing: leaving `thinking` out is off.
 * On the always-thinking ones, leaving it out thinks at the default effort, inside a
 * max_tokens sized for an answer alone (the link planner's is 700), so the reply can be
 * cut off before it starts. Effort `low` is the closest those models come to off: it skips
 * thinking on most simple requests.
 */
export function quietThinkingParams(model: string): { output_config?: { effort: 'low' } } {
  return isAlwaysThinkingModel(model) ? { output_config: { effort: 'low' } } : {}
}

// ───────────────────────────── refusal fallback ─────────────────────────────

/** The beta that carries `fallbacks: "default"`. The older array form uses a different
 *  header, and pairing either header with the other form is a 400. */
export const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01'

/** Models whose safety classifiers can decline a request (`stop_reason: "refusal"`) and
 *  that accept the server-side fallback. On Sonnet 5.5, `"default"` re-runs a `cyber` or
 *  `frontier_llm` decline on Sonnet 5 inside the same call; it does not retry `bio`,
 *  `reasoning_extraction` or `general_harms`, which still end the turn as a refusal. */
const SERVER_FALLBACK_MODELS = new Set(['claude-sonnet-5-5'])

/** The `fallbacks` field and its beta, for the models that take them. Claude API only:
 *  the compatible providers' sanitizer drops both (builderProviders KEPT_PARAMS). */
export function serverFallbackParams(model: string): { fallbacks?: 'default'; betas?: string[] } {
  return SERVER_FALLBACK_MODELS.has(model) ? { fallbacks: 'default', betas: [SERVER_FALLBACK_BETA] } : {}
}

// ───────────────────────────── Turbo (fast mode) ─────────────────────────────

/**
 * The model the composer's Turbo toggle runs, at fast output speed (`speed: "fast"`).
 * Measured on the same code-writing prompt: ~658 tok/s, against ~204 for Opus 5.5 at
 * standard speed and ~86 for Sonnet 4.6 in real builds — a ~3,500-token widget writes in
 * seconds instead of half a minute. Fixed, not user-picked: fast mode exists on only a
 * few Opus models, and Opus 4.8's is a research preview this deployment cannot use.
 */
export const FAST_CODEGEN_MODEL = 'claude-opus-5-5'
/** Fast mode is only accepted on the beta endpoint, with this flag. */
export const FAST_MODE_BETA = 'fast-mode-2026-02-01'
/** The id fast turns are BILLED and recorded under. Fast mode is priced at 2× the model's
 *  standard rate, and every billing path prices by model id (see MODEL_RATES), so the
 *  premium rides on the id. Never sent to the API. */
export const FAST_BILLING_MODEL = 'claude-opus-5-5-fast'

/** What a turn runs on: the model sent to the API, the id it is billed under, and its speed. */
export function turnModel(model: string, speed?: unknown): { model: string; billingModel: string; speed?: 'fast' } {
  return speed === 'fast'
    ? { model: FAST_CODEGEN_MODEL, billingModel: FAST_BILLING_MODEL, speed: 'fast' }
    : { model, billingModel: model }
}

/**
 * Output effort for a widget build with thinking on, unless the turn asks for another
 * (deep think: 'high'; a lighter retry after a timeout: 'low').
 *
 * Left unset, the API's default is 'high', and on a new widget the model spent its whole
 * wall clock reasoning before writing a line: Sonnet 4.6 writes ~86 tok/s, so 12k–25k
 * thinking tokens is 150–300 s. Measured in prod (2026-10-24/25): one "live weather
 * dashboard" thought 160 s on its first round, the next one 298 s and was cut off with
 * nothing built. 'medium' is what the Copilot already runs by default (copilotContract).
 *
 * Every lane of a turn runs at the same effort, deliberately: effort is part of the cached
 * prefix, and an agent at a different one would write its own copy of it.
 */
export const BUILD_EFFORT = 'medium' as const

/**
 * The effort of a build turn. ONE function, because the generate route, the build sweep and
 * both pre-warms must agree: a pre-warm at another effort writes an entry the turn never reads.
 * Thinking off (fast) sends none, which widgetRequestBase maps per model.
 */
export function buildTurnEffort(turn: { fast?: boolean; deep?: boolean }): 'high' | typeof BUILD_EFFORT | undefined {
  if (turn.deep) return 'high'
  return turn.fast ? undefined : BUILD_EFFORT
}

/** The effort an app build retried after running out of wall clock runs at. */
export const LIGHT_BUILD_EFFORT = 'low'

/**
 * Thinking and effort for a background build turn (executeBuildJob).
 *
 * The lighter retry after a timeout also switches thinking OFF where the model allows it.
 * Effort 'low' alone did not bound the reasoning: measured in prod (2026-10-27), a Sonnet
 * 4.6 build of a six-level language course thought 297 s on its first run AND on its lite
 * retry, was cut off both times and never wrote a line. Without thinking the model goes
 * straight to the module. Where thinking cannot be switched off, the retry stays at
 * effort low (see widgetRequestBase).
 */
export function buildJobReasoning(
  turn: { fast?: boolean; lite?: boolean; deep?: boolean },
  model: string
): { thinking: boolean; effort?: string } {
  const thinking = !turn.fast && !(turn.lite && !isAlwaysThinkingModel(model))
  const effort = turn.lite ? LIGHT_BUILD_EFFORT : thinking ? buildTurnEffort(turn) : undefined
  return { thinking, effort }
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
  if (!thinkingOn && !isAlwaysThinkingModel(model)) return 512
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
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'Fast builds at a lower price — the default' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'The previous Sonnet' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', hint: 'Fastest and most economical' }
]

// Sonnet 5.5 is the default: measured on the same prompts (2026-11, one build each, with the
// planner), new widgets finished in about 45 s against 315-900 s on Sonnet 4.6, at about a
// third of the cost per build. A user's saved pick is kept (useApiKey reads it first).
export const DEFAULT_CODEGEN_MODEL = 'claude-sonnet-5-5'

/** Whether an id is one we offer — guards persisted/user-supplied values. */
export function isCodegenModel(id: string): boolean {
  return CODEGEN_MODELS.some((m) => m.id === id)
}

/**
 * Working input budget for a widget builder conversation, in tokens.
 *
 * A SOFT budget, deliberately well under what these models actually accept: the point
 * is the cost and latency of a request the builder re-sends in full every turn, not the
 * hard ceiling. A turn already carries ~32k of capability cards and briefs plus the
 * entire current module before any history, so this is the level at which the thread
 * itself starts to dominate what the user pays per question.
 */
export const WIDGET_CONTEXT_LIMIT = 200_000

export function widgetContextLimit(_model: string): number {
  // Per-model today only in shape — every model we offer gets the same working budget,
  // and the signature is here so raising it for one of them stays a one-line change.
  return WIDGET_CONTEXT_LIMIT
}
