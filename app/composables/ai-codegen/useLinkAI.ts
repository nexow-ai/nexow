// Client wrapper around Link codegen. Mirrors useWidgetAI but generates a Link
// module (exports connect(ctx)) instead of a widget. Routes through the shared
// transport (useAnthropicStream) so it honors private vs platform mode too.

import { ref } from 'vue'
import { sanitizeCode } from '~/composables/ai-codegen/useWidgetAI'
import { LINK_CONTRACT_PROMPT, buildLinkPrompt } from '~/ai-codegen/linkContract'
import { CODEGEN_MAX_TOKENS } from '~/ai-codegen/config'
import { streamCompletion, generateTitle } from '~/composables/ai-codegen/useAnthropicStream'
import { useApiKey } from '~/composables/ai-codegen/useApiKey'

/** Context about one endpoint widget, so the model knows what it emits/accepts. */
export interface LinkEndpointInfo {
  code: string
  history?: { prompt: string }[]
}

export interface LinkGenerateInput {
  prompt: string
  bidirectional: boolean
  previousCode?: string
  history?: { prompt: string }[]
  source: LinkEndpointInfo
  target: LinkEndpointInfo
}

export function useLinkAI() {
  const { model } = useApiKey()
  const generating = ref(false)
  const streamedCode = ref('')
  const error = ref<string | null>(null)

  async function generate(input: LinkGenerateInput): Promise<string> {
    generating.value = true
    streamedCode.value = ''
    error.value = null
    try {
      const raw = await streamCompletion({
        model: model.value,
        maxTokens: CODEGEN_MAX_TOKENS,
        thinking: true,
        system: LINK_CONTRACT_PROMPT,
        userContent: buildLinkPrompt({
          prompt: input.prompt,
          bidirectional: input.bidirectional,
          previousCode: input.previousCode,
          history: input.history,
          source: { code: input.source.code, history: input.source.history },
          target: { code: input.target.code, history: input.target.history }
        }),
        endpoint: '/api/links/generate',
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
