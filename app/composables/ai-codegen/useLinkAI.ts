// Client wrapper around Link codegen. Mirrors useWidgetAI but generates a Link
// module (exports connect(ctx)) instead of a widget. Routes through the shared
// transport (useAnthropicStream) so it honors private vs platform mode too.

import { ref } from 'vue'
import { sanitizeCode } from '~/composables/ai-codegen/useWidgetAI'
import { LINK_CONTRACT_PROMPT, buildLinkPrompt } from '~/ai-codegen/linkContract'
import { CODEGEN_MAX_TOKENS } from '~/ai-codegen/config'
import { addUsage, type TokenUsage } from '~/ai-codegen/usage'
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

export interface LinkGenerateResult {
  code: string
  /** Tokens the generation spent, or null when no transport path reported usage. */
  usage: TokenUsage | null
}

export function useLinkAI() {
  const { model } = useApiKey()
  const generating = ref(false)
  const streamedCode = ref('')
  const error = ref<string | null>(null)
  // Instance-local: the link editor that drives generate() is the same composable
  // instance that owns the Stop button, so the controller need not be keyed by id.
  let controller: AbortController | null = null

  async function generate(input: LinkGenerateInput): Promise<LinkGenerateResult> {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    generating.value = true
    streamedCode.value = ''
    error.value = null
    let usage: TokenUsage | null = null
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
        signal,
        onText: (full) => { streamedCode.value = full },
        onUsage: (u) => { usage = usage ? addUsage(usage, u) : u }
      })
      const code = sanitizeCode(raw)
      streamedCode.value = code
      return { code, usage }
    } catch (e) {
      // A cancel isn't an error: leave error null so useLinks.generate no-ops.
      if (signal.aborted) throw e
      error.value = e instanceof Error ? e.message : String(e)
      throw e
    } finally {
      generating.value = false
      controller = null
    }
  }

  /** Cancel the in-flight generation (Stop button). */
  function abort(): void {
    controller?.abort()
    controller = null
  }

  return { generating, streamedCode, error, generate, generateTitle, abort }
}
