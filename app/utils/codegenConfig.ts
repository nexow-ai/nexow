// Single source of truth for the codegen request shape — token cap, thinking
// config, and prompt caching — shared by the client composables, the shared tool
// loop, and the Nitro routes so the two AI modes can't drift on the cost-sensitive
// parameters (SCALABILITY_FINDINGS #36, #37). DOM-free: safe to import anywhere.
//
// The model default + allow-list live in ./models (the user-facing selector);
// re-exported here so a call site has one codegen-config import.

export { DEFAULT_CODEGEN_MODEL, isCodegenModel } from './models'

/** Token cap for a widget/link generation, shared by every call site. */
export const CODEGEN_MAX_TOKENS = 64000

/**
 * Canonical Anthropic `thinking` config from a boolean flag. The boolean→adaptive
 * mapping lives here only — it was duplicated in widgetToolLoop and
 * useAnthropicStream and could drift (one passed `thinking: true`, another
 * `{ type: 'adaptive' }`).
 */
export function normalizeThinking(flag?: boolean): { type: 'adaptive' } | undefined {
  return flag ? { type: 'adaptive' } : undefined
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
