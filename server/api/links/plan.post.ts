// Link PLANNER proxy (platform mode). One small routing turn that turns a
// natural-language wiring request into a JSON plan — which widget to link with, or
// which connection/bot/agent to rebuild against — before the expensive codegen in
// ./generate.post.ts runs.
//
// Shaped like server/api/bots/generate.post.ts (single turn, no tool loop, JSON out,
// streamed as plain text so useAnthropicStream consumes it identically) rather than
// like its own sibling ./generate.post.ts, because that is what it is: a small
// bounded JSON answer, not module source. Falls under the same `codegen` guard scope
// as everything else on /api/links/, so it inherits the platform-mode off-switch,
// the per-IP budget and the body cap.

import {
  LINK_PLAN_SYSTEM_PROMPT,
  LINK_PLAN_MAX_TOKENS,
  buildLinkPlanPrompt,
  type LinkPlanInput
} from '../../../app/codegen/linkPlanContract'
import { cachedSystem, quietThinkingParams } from '../../../app/codegen/config'
import { encodeUsageTrailer, totalTokens, usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS, validateLinkPlanBody } from '../../utils/requestGuards'
import { closeAiTextStream, failAiTextStream } from '../../utils/aiStreamFrames'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { resolveNexowModel } from '~/ai/models'
import { requireUserId } from '../../utils/requestUser'

type PlanBody = Partial<LinkPlanInput> & { model?: string }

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

  const body = await readBody<PlanBody>(event)
  const request = (body?.request ?? '').trim()
  if (!request) throw createError({ statusCode: 400, statusMessage: 'Missing request' })

  const violation = validateLinkPlanBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  const model = resolveNexowModel(body?.model)
  const client = platformClient(apiKey)
  const userContent = buildLinkPlanPrompt({
    request,
    self: { id: body?.self?.id ?? '', title: body?.self?.title ?? '', summary: body?.self?.summary },
    widgets: body?.widgets ?? [],
    sources: body?.sources ?? []
  })

  const gate = await openCreditGate(event, {
    model,
    maxTokens: LINK_PLAN_MAX_TOKENS,
    inputCap: estimateTokens(userContent.length + LINK_PLAN_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'link',
    route: '/api/links/plan'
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
            // A routing pick sized for its answer alone (LINK_PLAN_MAX_TOKENS).
            ...quietThinkingParams(model),
            system: cachedSystem(LINK_PLAN_SYSTEM_PROMPT),
            messages: [{ role: 'user', content: userContent }]
          },
          { signal: ac.signal }
        )
        stream.on('text', (delta) => { outChars += delta.length; controller.enqueue(encoder.encode(delta)) })
        const message = await stream.finalMessage()
        usage = usageFromMessage(message as { usage?: unknown }) ?? usage
        await gate.finish({ usage, outChars, label: request })
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        closeAiTextStream(controller)
      } catch (err) {
        if (!cancelled) {
          await gate.finish({ usage, outChars, label: request })
          // In band, not controller.error(): the 200 went out when the stream opened,
          // so erroring it here only truncates the body — which the client cannot tell
          // apart from a successful empty plan.
          failAiTextStream(controller, err, '/api/links/plan')
        }
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
      event.waitUntil?.(gate.finish({ usage, outChars, label: request }))
    }
  })
})
