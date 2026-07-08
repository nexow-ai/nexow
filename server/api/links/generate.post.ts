// AI codegen proxy for Links. Keeps the Anthropic key server-side and streams the
// generated Link module source (exports connect(ctx)) back to the browser as plain
// text. Mirrors server/api/widgets/generate.post.ts.

import Anthropic from '@anthropic-ai/sdk'
import { LINK_CONTRACT_PROMPT, buildLinkPrompt } from '../../../app/codegen/linkContract'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel } from '../../../app/codegen/config'
import { CODEGEN_MAX_TOKENS, cachedSystem, normalizeThinking } from '../../../app/codegen/config'
import { encodeUsageTrailer, totalTokens, usageFromMessage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS, validateLinkGenerateBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'

interface Endpoint {
  code?: string
  history?: { prompt: string }[]
}

interface GenerateBody {
  prompt?: string
  bidirectional?: boolean
  previousCode?: string
  history?: { prompt: string }[]
  source?: Endpoint
  target?: Endpoint
  model?: string
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)'
    })
  }

  const body = await readBody<GenerateBody>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) {
    throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  }

  // Per-field size caps (prompt + both widget sources) before the key-spending call.
  const violation = validateLinkGenerateBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // Honor the user's model choice (validated against the allow-list); default to
  // Opus. Mirrors server/api/widgets/generate.post.ts.
  const model = body?.model && isCodegenModel(body.model) ? body.model : DEFAULT_CODEGEN_MODEL

  const client = new Anthropic({ apiKey })
  const userContent = buildLinkPrompt({
    prompt,
    bidirectional: !!body?.bidirectional,
    previousCode: body?.previousCode,
    history: body?.history,
    source: { code: body?.source?.code ?? '', history: body?.source?.history },
    target: { code: body?.target?.code ?? '', history: body?.target?.history }
  })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  // Abort the Anthropic call on consumer disconnect (cancel) or overall timeout so
  // an abandoned/stalled generation stops spending tokens. Mirrors widgets/generate.
  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        const ms = client.messages.stream(
          {
            model,
            max_tokens: CODEGEN_MAX_TOKENS,
            thinking: normalizeThinking(true),
            system: cachedSystem(LINK_CONTRACT_PROMPT),
            messages: [{ role: 'user', content: userContent }]
          },
          { signal: ac.signal }
        )
        ms.on('text', (delta) => controller.enqueue(encoder.encode(delta)))
        const message = await ms.finalMessage()
        // Token spend rides at the end of the stream behind the usage marker —
        // the client transport strips it and records the accounting event.
        const usage = usageFromMessage(message)
        if (usage && totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        controller.close()
      } catch (err) {
        if (!cancelled) controller.error(err)
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
    }
  })
})
