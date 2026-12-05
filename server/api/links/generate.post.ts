// AI codegen proxy for Links. Keeps the Anthropic key server-side and streams the
// generated Link module source (exports connect(ctx)) back to the browser as plain
// text. Mirrors server/api/widgets/generate.post.ts.

import { LINK_CONTRACT_PROMPT, buildLinkPrompt } from '../../../app/codegen/linkContract'

import { CODEGEN_MAX_TOKENS, cachedSystem, normalizeThinking } from '../../../app/codegen/config'
import { encodeUsageTrailer, totalTokens, usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS, validateLinkGenerateBody } from '../../utils/requestGuards'
import { closeAiTextStream, failAiTextStream } from '../../utils/aiStreamFrames'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { resolveNexowModel } from '~/ai/models'
import { requireUserId } from '../../utils/requestUser'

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
  // Strangers are refused before their input is read; the credit gate below checks again (memoized).
  await requireUserId(event, 'Sign in to use platform AI')
  const config = useRuntimeConfig(event)
  const apiKey = platformAiKey(event)
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'AI platform key not configured (set NUXT_OPENROUTER_API_KEY)'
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
  const model = resolveNexowModel(body?.model)

  const client = platformClient(apiKey)
  const userContent = buildLinkPrompt({
    prompt,
    bidirectional: !!body?.bidirectional,
    previousCode: body?.previousCode,
    history: body?.history,
    source: { code: body?.source?.code ?? '', history: body?.source?.history },
    target: { code: body?.target?.code ?? '', history: body?.target?.history }
  })

  // Reserve credits before spending the operator's key (single turn). Caps the output
  // budget to what the user can afford; two-phase settle at the end.
  const gate = await openCreditGate(event, {
    model,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(userContent.length + LINK_CONTRACT_PROMPT.length),
    rounds: 1,
    kind: 'link',
    route: '/api/links/generate'
  })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  // Abort the Anthropic call on consumer disconnect (cancel) or overall timeout so
  // an abandoned/stalled generation stops spending tokens. Mirrors widgets/generate.
  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  // Hoisted so the cancel() disconnect path can settle the partial spend. usage is
  // only known at finalMessage(); on an early abort we fall back to the char floor.
  let usage = zeroUsage()
  let outChars = 0

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        const ms = client.messages.stream(
          {
            model,
            max_tokens: gate.cappedMaxTokens,
            thinking: normalizeThinking(true),
            system: cachedSystem(LINK_CONTRACT_PROMPT),
            messages: [{ role: 'user', content: userContent }]
          },
          { signal: ac.signal }
        )
        ms.on('text', (delta) => { outChars += delta.length; controller.enqueue(encoder.encode(delta)) })
        const message = await ms.finalMessage()
        usage = usageFromMessage(message) ?? usage
        // Settle before closing so the Worker stays alive through the ledger write.
        await gate.finish({ usage, outChars, label: prompt })
        // Token spend rides at the end of the stream behind the usage marker —
        // the client transport strips it and records the accounting event.
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        closeAiTextStream(controller)
      } catch (err) {
        if (!cancelled) {
          await gate.finish({ usage, outChars, label: prompt })
          // In band, not controller.error(): the 200 went out when the stream opened,
          // so erroring it here only truncates the body — which the client cannot tell
          // apart from a successful empty generation.
          failAiTextStream(controller, err, '/api/links/generate')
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
