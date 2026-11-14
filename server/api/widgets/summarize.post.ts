// Compaction proxy for the widget builder chat. Given the older turns of a build
// conversation, returns one summary that stands in for them so the thread stops
// re-sending its whole history on every turn.
//
// A route of its own, rather than a mode on /api/widgets/generate: that route's job is
// to BUILD (chat system prompt, the write_widget tool surface, a durable build job per
// call, a 5-minute window), and none of it applies to a turn that writes prose about a
// transcript. This mirrors title.post.ts — a small, single-turn, credit-gated call that
// keeps the operator key server-side.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_SUMMARY_MAX_TOKENS, WIDGET_SUMMARY_SYSTEM } from '../../../app/codegen/widgetPrompt'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel, quietThinkingParams } from '../../../app/codegen/config'
import { usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { validateWidgetSummarizeBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { gateActivityFor } from '../../utils/widgetActivity'

interface SummarizeBody {
  transcript?: string
  model?: string
  /** The widget the spend belongs to (its Stats tab). */
  widgetId?: string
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

  const body = await readBody<SummarizeBody>(event)
  const transcript = (body?.transcript ?? '').trim()
  if (!transcript) {
    throw createError({ statusCode: 400, statusMessage: 'Missing transcript' })
  }

  const violation = validateWidgetSummarizeBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // The caller's own codegen model: a build conversation is technical, and the summary
  // is the only record of it that survives. Guarded against an arbitrary id.
  const model = typeof body?.model === 'string' && isCodegenModel(body.model)
    ? body.model
    : DEFAULT_CODEGEN_MODEL

  const gate = await openCreditGate(event, {
    model,
    maxTokens: WIDGET_SUMMARY_MAX_TOKENS,
    inputCap: estimateTokens(transcript.length + WIDGET_SUMMARY_SYSTEM.length),
    rounds: 1,
    kind: 'widget',
    route: '/api/widgets/summarize',
    ...gateActivityFor(body?.widgetId, 'summarize', event)
  })

  const client = new Anthropic({ apiKey })
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model,
      max_tokens: gate.cappedMaxTokens,
      ...quietThinkingParams(model),
      system: WIDGET_SUMMARY_SYSTEM,
      messages: [{ role: 'user', content: transcript }]
    })
  } catch (err) {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    throw err
  }

  const usage = usageFromMessage(message) ?? zeroUsage()
  await gate.finish({ usage, label: 'compact chat' })

  const summary = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim()

  // An empty summary is a failed compaction, not an empty conversation — the caller
  // must keep the transcript it has rather than replace it with nothing.
  return { summary, usage: usageFromMessage(message) ?? undefined }
})
