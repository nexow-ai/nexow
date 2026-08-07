// Client wrapper around the Link planner. Mirrors useBotAI's generateBot — a
// single JSON turn over the shared transport (private/BYOK → api.anthropic.com;
// platform → /api/links/plan) — rather than useLinkAI, which streams module source.
//
// Never throws for a bad model answer: parseLinkPlan validates every id against the
// inventory that was sent and degrades an unresolvable response to
// { action: 'unsupported' }, so the caller always has something to show.

import { ref } from 'vue'
import {
  LINK_PLAN_SYSTEM_PROMPT,
  LINK_PLAN_MAX_TOKENS,
  buildLinkPlanPrompt,
  parseLinkPlan,
  type LinkPlan,
  type LinkPlanInput
} from '~/codegen/linkPlanContract'
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { addUsage, totalTokens, zeroUsage } from '~/codegen/usage'
import { streamCompletion } from '~/composables/codegen/useAnthropicStream'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { recordUsage } from '~/composables/account/useUsage'

export function useLinkPlanAI() {
  const { mode } = useApiKey()
  const planning = ref(false)
  const error = ref<string | null>(null)
  let controller: AbortController | null = null

  /** Resolve a natural-language wiring request against the inventory. Returns null
   *  only when the call itself failed (transport, credits, cancel) — a model answer
   *  that could not be resolved comes back as an 'unsupported' plan. */
  async function plan(input: LinkPlanInput): Promise<LinkPlan | null> {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    planning.value = true
    error.value = null
    // The planner deliberately runs on the default model rather than the user's
    // codegen pick: it is a routing turn, and paying Opus rates to choose an id
    // would cost more than the generation it precedes.
    const model = DEFAULT_CODEGEN_MODEL
    let usage = zeroUsage()
    try {
      const raw = await streamCompletion({
        model,
        maxTokens: LINK_PLAN_MAX_TOKENS,
        thinking: false,
        system: LINK_PLAN_SYSTEM_PROMPT,
        userContent: buildLinkPlanPrompt(input),
        endpoint: '/api/links/plan',
        body: input,
        signal,
        onText: () => {},
        onUsage: (u) => { usage = addUsage(usage, u) }
      })
      if (totalTokens(usage) > 0) {
        void recordUsage({ kind: 'link', mode: mode.value, model, label: input.request, usage })
      }
      return parseLinkPlan(raw, input)
    } catch (e) {
      // A cancel isn't an error: leave error null so the caller just stops.
      if (signal.aborted) return null
      error.value = e instanceof Error ? e.message : String(e)
      return null
    } finally {
      planning.value = false
      controller = null
    }
  }

  function abort(): void {
    controller?.abort()
    controller = null
  }

  return { planning, error, plan, abort }
}
