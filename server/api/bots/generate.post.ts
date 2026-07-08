// Bot codegen proxy (platform mode). Mirrors server/api/widgets/generate but
// simpler: no tool loop, no venue docs — the model emits one small JSON
// BotSpec. Streams the text back token-by-token (so the client transport in
// useAnthropicStream can consume it identically to widget codegen), with the token
// usage appended behind the usage trailer.
//
// Gated by the platform-codegen off-switch (this route maps to the `codegen` guard
// scope, so it returns 503 unless NEXOW_PLATFORM_CODEGEN is set) — otherwise the
// client uses private/BYOK mode and never spends the operator's key.

import Anthropic from '@anthropic-ai/sdk'
import { BOT_SYSTEM_PROMPT, buildBotPrompt, BOT_MAX_TOKENS } from '../../../app/codegen/botPrompt'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel, cachedSystem } from '../../../app/codegen/config'
import { encodeUsageTrailer, totalTokens, usageFromMessage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS, FIELD_CAPS } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'

interface GenerateBody {
  prompt?: string
  model?: string
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)' })
  }

  const body = await readBody<GenerateBody>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  if (prompt.length > FIELD_CAPS.prompt) {
    throw createError({ statusCode: 413, statusMessage: `prompt exceeds the ${FIELD_CAPS.prompt}-character limit` })
  }

  const model = body?.model && isCodegenModel(body.model) ? body.model : DEFAULT_CODEGEN_MODEL
  const client = new Anthropic({ apiKey })
  const userContent = buildBotPrompt({ prompt })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        const stream = client.messages.stream(
          {
            model,
            max_tokens: BOT_MAX_TOKENS,
            system: cachedSystem(BOT_SYSTEM_PROMPT),
            messages: [{ role: 'user', content: userContent }]
          },
          { signal: ac.signal }
        )
        stream.on('text', (delta) => controller.enqueue(encoder.encode(delta)))
        const message = await stream.finalMessage()
        const usage = usageFromMessage(message as { usage?: unknown })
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
