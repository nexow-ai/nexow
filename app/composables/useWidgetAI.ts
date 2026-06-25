// Client wrapper around widget codegen. Routes through the shared transport
// (useAnthropicStream), which talks either to the Nitro proxy (platform mode) or
// straight to Anthropic with the user's own key (private mode).

import { ref } from 'vue'
import { WIDGET_CONTRACT_PROMPT, buildGenerationPrompt } from '~/utils/widgetContract'
import { streamCompletion, generateTitle } from '~/composables/useAnthropicStream'
import { useApiKey } from '~/composables/useApiKey'

export interface GenerateInput {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: { id: string; name: string; connected: boolean; brief?: string }[]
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

  /** Generate widget code; streams into `streamedCode` and resolves with the final source. */
  async function generate(input: GenerateInput): Promise<string> {
    generating.value = true
    streamedCode.value = ''
    error.value = null
    try {
      const raw = await streamCompletion({
        model: model.value,
        maxTokens: 64000,
        thinking: true,
        system: WIDGET_CONTRACT_PROMPT,
        userContent: buildGenerationPrompt(input),
        endpoint: '/api/widgets/generate',
        body: input,
        onText: (full) => { streamedCode.value = full }
      })
      const code = sanitizeCode(raw)
      streamedCode.value = code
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
