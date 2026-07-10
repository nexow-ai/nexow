// The codegen contract: the request shape (token cap, thinking config, prompt
// caching) AND the model allow-list/selector — merged into one DOM-free module so
// the client composables, the shared tool loop, and the Nitro routes all agree on
// the cost-sensitive parameters and the set of offered models (no drift).
// (Was app/utils/codegenConfig.ts + app/utils/models.ts; SCALABILITY_FINDINGS #36, #37.)

// ───────────────────────────── request shape ─────────────────────────────

/** Token cap for a widget/link generation, shared by every call site. */
export const CODEGEN_MAX_TOKENS = 64000

/**
 * Canonical Anthropic `thinking` config from a boolean flag. The boolean→adaptive
 * mapping lives here only — it was duplicated in widgetToolLoop and
 * useAnthropicStream and could drift (one passed `thinking: true`, another
 * `{ type: 'adaptive' }`).
 *
 * `display: 'summarized'` is deliberate: on these models the default is 'omitted',
 * which streams EMPTY thinking blocks — so the model can reason for many seconds
 * with nothing to show, and the widget creator looks frozen. Summarized reasoning
 * lets the UI surface a live "what it's thinking" feed (see codegen/activity.ts).
 */
export function normalizeThinking(
  flag?: boolean
): { type: 'adaptive'; display: 'summarized' } | undefined {
  return flag ? { type: 'adaptive', display: 'summarized' } : undefined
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
