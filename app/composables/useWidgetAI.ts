// Client wrapper around widget codegen. Routes through the shared transport
// (useAnthropicStream), which talks either to the Nitro proxy (platform mode) or
// straight to Anthropic with the user's own key (private mode).

import { ref } from 'vue'
import {
  WIDGET_CONTRACT_PROMPT,
  buildGenerationPrompt,
  buildRepairPrompt,
  lintWidgetCode,
  type GenProvider
} from '~/utils/widgetContract'
import { streamCompletion, generateTitle } from '~/composables/useAnthropicStream'
import { useApiKey } from '~/composables/useApiKey'

export interface GenerateInput {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
}

/** Strip accidental markdown fences the model might add despite instructions. */
export function sanitizeCode(raw: string): string {
  let code = raw.trim()
  const fence = /^```(?:[a-zA-Z]+)?\n([\s\S]*?)\n```$/
  const m = code.match(fence)
  if (m && m[1] !== undefined) code = m[1]
  return code.trim()
}

export function useWidgetAI() {
  const { model } = useApiKey()
  const generating = ref(false)
  const streamedCode = ref('')
  const error = ref<string | null>(null)

  // One generation turn over the shared transport (same path for the initial pass
  // and the repair pass; works in both platform and private/BYOK mode).
  function streamOnce(input: GenerateInput): Promise<string> {
    return streamCompletion({
      model: model.value,
      maxTokens: 64000,
      thinking: true,
      system: WIDGET_CONTRACT_PROMPT,
      userContent: buildGenerationPrompt(input),
      endpoint: '/api/widgets/generate',
      body: input,
      onText: (full) => { streamedCode.value = full }
    })
  }

  /** Generate widget code; streams into `streamedCode` and resolves with the final
   *  source. After the first pass, a static check (lintWidgetCode) verifies the
   *  code targets real providers; if not, ONE repair turn corrects it. A clean
   *  widget — the common case — skips the repair, so it costs nothing extra. */
  async function generate(input: GenerateInput): Promise<string> {
    generating.value = true
    streamedCode.value = ''
    error.value = null
    try {
      let code = sanitizeCode(await streamOnce(input))
      streamedCode.value = code

      const issues = lintWidgetCode(code, input.providers)
      if (issues.length) {
        try {
          const repaired = sanitizeCode(
            await streamOnce({ ...input, previousCode: code, prompt: buildRepairPrompt(input.prompt, issues) })
          )
          // Accept the repair only if it actually reduced the problems; otherwise
          // the first attempt is no worse, so keep it.
          if (repaired && lintWidgetCode(repaired, input.providers).length < issues.length) code = repaired
        } catch {
          // Repair pass failed (e.g. network) — the first attempt is still usable.
        }
        streamedCode.value = code
      }
      return code
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      generating.value = false
    }
  }

  return { generating, streamedCode, error, generate, generateTitle }
}
