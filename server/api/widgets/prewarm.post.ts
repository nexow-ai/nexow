// Cache pre-warm for a widget chat turn (see useWidgetChat's prewarm). While the user is
// still typing, write the prompt cache for the prefix their turn will send — system,
// tools, the stable context block — with a `max_tokens: 0` call, so the turn itself
// starts warm. Measured on a ~60k-token prefix: first token 7.1 s cold, ~1 s warm.
//
// A client that cannot assemble the turn (the mobile app) sends what it would send to
// /api/widgets/generate — `turn` and the code it amends — and the block is built here
// the way that route builds it (utils/turnRequest.ts).
//
// A route of its own, like summarize/title: no build job, no stream, no tools run.
// Credit-gated like every operator-keyed call; the cache write it bills is the one the
// turn would otherwise make itself, moved earlier.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_CHAT_SYSTEM } from '../../../app/codegen/widgetPrompt'
import { WEB_SEARCH_TOOL, WIDGET_CHAT_TOOLS, widgetMessagesApi, widgetPrewarmRequest, widgetRequestBase } from '../../../app/codegen/widgetToolLoop'
import { DEFAULT_CODEGEN_MODEL, buildTurnEffort, isCodegenModel, turnModel } from '../../../app/codegen/config'
import { usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { buildEffortOverride, buildModelOverride, validateWidgetPrewarmBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { gateActivityFor } from '../../utils/widgetActivity'
import { applyWidgetTurn, leadingContextBlock, type TurnCarrier } from '../../utils/turnRequest'
import type { WidgetTurnRequest } from '../../utils/widgetTurn'
import type { WidgetFile } from '../../../app/widgets/files'

interface PrewarmBody {
  stable?: string
  /** The widget the spend belongs to (its Stats tab). */
  widgetId?: string
  model?: string
  fast?: boolean
  deep?: boolean
  webSearch?: boolean
  /** 'fast' for a Turbo turn — speed is part of the cached prefix. */
  speed?: string
  /** Instead of `stable`: the turn as the mobile app sends it to generate. */
  turn?: WidgetTurnRequest
  previousCode?: string
  previousFiles?: WidgetFile[]
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)' })
  }

  const body = await readBody<PrewarmBody>(event)
  const early = validateWidgetPrewarmBody(body)
  if (early) throw createError({ statusCode: early.statusCode, statusMessage: early.message })
  if (body && typeof body.stable !== 'string' && body.turn) {
    // Only the fields generate reads to build the turn — never `messages` or
    // `providers` from the caller, which would let it pick the block.
    const carrier: TurnCarrier = { turn: body.turn, previousCode: body.previousCode, previousFiles: body.previousFiles }
    await applyWidgetTurn(event, carrier)
    const block = leadingContextBlock(carrier.messages)
    if (block) body.stable = block
  }
  const stable = typeof body?.stable === 'string' ? body.stable : ''
  if (!stable.trim()) throw createError({ statusCode: 400, statusMessage: 'Missing stable context' })
  const violation = validateWidgetPrewarmBody(body)
  if (violation) throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })

  const { model, billingModel, speed } = turnModel(
    buildModelOverride() ?? (typeof body.model === 'string' && isCodegenModel(body.model) ? body.model : DEFAULT_CODEGEN_MODEL),
    body.speed
  )
  // Exactly the prefix /api/widgets/generate sends for a chat turn with these toggles —
  // any difference and the turn misses the entry this writes.
  const base = widgetRequestBase({
    model,
    thinking: !body.fast,
    // Same effort and tools generate sends for this turn.
    effort: buildEffortOverride(buildTurnEffort(body)),
    system: WIDGET_CHAT_SYSTEM,
    tools: WIDGET_CHAT_TOOLS,
    apiSpec: true,
    serverTools: body.webSearch ? [WEB_SEARCH_TOOL] : undefined,
    speed
  })

  const gate = await openCreditGate(event, {
    model: billingModel,
    maxTokens: 1,
    inputCap: estimateTokens(stable.length + WIDGET_CHAT_SYSTEM.length),
    rounds: 1,
    kind: 'widget',
    route: '/api/widgets/prewarm',
    ...gateActivityFor(body?.widgetId, 'prewarm', event)
  })

  const client = new Anthropic({ apiKey })
  let message: Anthropic.Message
  try {
    message = await widgetMessagesApi(client, base).create(widgetPrewarmRequest(base, stable) as never) as Anthropic.Message
  } catch (err) {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    throw err
  }
  const usage = usageFromMessage(message) ?? zeroUsage()
  await gate.finish({ usage, label: 'warm build cache' })
  return { usage }
})
