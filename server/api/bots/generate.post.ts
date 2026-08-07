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
import { encodeUsageTrailer, totalTokens, usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS, FIELD_CAPS } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { closeAiTextStream, failAiTextStream } from '../../utils/aiStreamFrames'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'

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

  // Reserve credits before spending the operator's key (single small turn). Caps the
  // output budget to what the user can afford; two-phase settle at the end.
  const gate = await openCreditGate(event, {
    model,
    maxTokens: BOT_MAX_TOKENS,
    inputCap: estimateTokens(userContent.length + BOT_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'bot',
    route: '/api/bots/generate'
  })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  // Hoisted so the cancel() disconnect path can settle the partial spend.
  let usage = zeroUsage()
  let outChars = 0

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        const stream = client.messages.stream(
          {
            model,
            max_tokens: gate.cappedMaxTokens,
            system: cachedSystem(BOT_SYSTEM_PROMPT),
            messages: [{ role: 'user', content: userContent }]
          },
          { signal: ac.signal }
        )
        stream.on('text', (delta) => { outChars += delta.length; controller.enqueue(encoder.encode(delta)) })
        const message = await stream.finalMessage()
        usage = usageFromMessage(message as { usage?: unknown }) ?? usage
        await gate.finish({ usage, outChars, label: prompt })
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        closeAiTextStream(controller)
      } catch (err) {
        if (!cancelled) {
          await gate.finish({ usage, outChars, label: prompt })
          // In band, not controller.error(): the 200 went out when the stream opened,
          // so erroring it here only truncates the body — which the client cannot tell
          // apart from a successful empty generation.
          failAiTextStream(controller, err, '/api/bots/generate')
        }
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
      event.waitUntil?.(gate.finish({ usage, outChars, label: prompt }))
    }
  })
})
