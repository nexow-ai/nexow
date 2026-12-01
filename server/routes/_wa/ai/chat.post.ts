// POST /_wa/ai/chat — `ctx.ai.chat({ provider?, model?, system?, messages, maxTokens? })`.
//
// Without `provider`: one non-streaming completion on the platform key, metered
// against the DEPLOYER's credits: gate → call → settle, the title/summarize routes'
// lifecycle. Nothing streams back to a backend (it reads a value), so the SDK's
// plain `messages.create` is the right call and the usage object arrives with the
// message. A refused gate (402) pauses the deployment — see ai.ts.
//
// With `provider` (openai, gemini, xai, deepseek, kimi, openrouter): the same call
// on the deployer's OWN key for that provider, from Connections → AI. No credits
// move — it is their bill — so the credit gate, which is otherwise the only bound
// on what a public route can make a backend spend, is replaced by a per-deployment
// rate limit. The provider must be declared in permissions.ai.providers.
//
// Result: `{ text, stopReason, model, usage }` (plus `provider` on a provider call).

import type Anthropic from '@anthropic-ai/sdk'
import { defineEventHandler } from 'h3'
import { usageFromMessage, totalTokens, zeroUsage } from '~/codegen/usage'
import { quietThinkingParams } from '~/codegen/config'
import { estimateTokens, openCreditGateForUser } from '../../../utils/billing/credits'
import { upstreamAiError } from '../../../utils/aiProviderError'
import {
  bumpWidgetAppAiUsage,
  recordWidgetAppUsageDoc,
  normalizeWidgetAppMaxTokens,
  normalizeWidgetAppMessages,
  normalizeWidgetAppSystem,
  openDeployerAiKey,
  pauseDeploymentForCredits,
  resolveProviderModel,
  resolveWidgetAppModel,
  resolveWidgetAppProvider,
  widgetAppAnthropicKey
} from '../../../utils/widgetApps/ai'
import { WaRefusal, defineWaRoute } from '../../../utils/widgetApps/waAuth'
import { logWidgetActivity } from '../../../utils/widgetActivity'
import { AiProviderChatError, completeWithProvider, toChatTurns, type ChatTurn, type ProviderCompletion } from '../../../utils/aiProviderChat'
import { RATE_BUCKET, hitSharedRateLimit } from '../../../utils/sharedRateLimit'
import type { RateLimitState } from '../../../utils/rateLimit'
import { platformClient } from '../../../utils/platformAi'
import { NEXOW_SOURCE, parseModelRef } from '~/ai/models'

/** Provider calls per deployment per hour on the deployer's own key. Generous for
 *  an app answering its users; a public route being hammered stops here. */
const BYOK_LIMIT = 300
const BYOK_WINDOW_MS = 3_600_000
const byokFallback = new Map<string, RateLimitState>()

export default defineEventHandler(defineWaRoute('ai/chat', async ({ body, deployment, manifest, payload, userId, supabase }, event) => {
  const req = body.req && typeof body.req === 'object' && !Array.isArray(body.req) ? (body.req as Record<string, unknown>) : {}

  // `model: '<venue>:<model>'` means the same as `{ provider, model }`.
  const ref = !req.provider && typeof req.model === 'string' ? parseModelRef(req.model) : null
  const byRef = ref && ref.source !== NEXOW_SOURCE ? ref : null
  const provider = resolveWidgetAppProvider(manifest, byRef ? byRef.source : req.provider)
  if (provider) {
    const model = resolveProviderModel(provider, byRef ? byRef.model : req.model)
    const system = normalizeWidgetAppSystem(req.system)
    const { messages } = normalizeWidgetAppMessages(req.messages)
    const maxTokens = normalizeWidgetAppMaxTokens(req.maxTokens)
    let turns: ChatTurn[]
    try {
      turns = toChatTurns(messages as { role: 'user' | 'assistant'; content: unknown }[])
    } catch (err) {
      throw new WaRefusal(200, (err as Error).message, 'badRequest')
    }

    const budget = await hitSharedRateLimit(supabase, RATE_BUCKET.widgetAppAiProvider, deployment.id, BYOK_LIMIT, BYOK_WINDOW_MS, byokFallback)
    if (!budget.allowed) {
      throw new WaRefusal(429, `AI provider budget exhausted for this deployment — retry in ${budget.retryAfter}s`, 'rateLimited')
    }

    const apiKey = await openDeployerAiKey(supabase, userId, provider)
    let result: ProviderCompletion
    try {
      result = await completeWithProvider({ provider, apiKey, model, system, messages: turns, maxTokens })
    } catch (err) {
      // The deployer's own key and account: their provider's reason IS actionable
      // (bad key, no balance, unknown model), unlike an operator-side outage.
      if (err instanceof AiProviderChatError) throw new WaRefusal(200, err.message, 'upstream')
      throw err
    }
    // Counted against the app like any AI call. No Account → Usage row: that ledger
    // prices tokens at Claude rates, which would misstate a bill paid elsewhere.
    await bumpWidgetAppAiUsage(supabase, deployment, payload.t, totalTokens(result.usage))
    // The widget's Stats tab still sees the call: tokens, no credits (paid to the provider).
    logWidgetActivity({
      userId,
      widgetId: deployment.widget_id,
      lineageId: deployment.lineage_id,
      deploymentId: deployment.id,
      invocationId: payload.j,
      category: 'ai',
      kind: 'backend-chat',
      status: 'ok',
      model: `${provider}:${model}`,
      tokens: result.usage,
      credits: 0,
      mode: 'provider',
      summary: `${manifest.name} · ai.chat`,
      details: { provider, stopReason: result.stopReason ?? null, trigger: payload.t }
    }, { event })
    return { text: result.text, stopReason: result.stopReason, model, provider, usage: result.usage }
  }

  const apiKey = widgetAppAnthropicKey(event)
  if (!apiKey) throw new WaRefusal(503, 'platform AI is not configured on this server', 'unavailable')

  const model = resolveWidgetAppModel(manifest, req.model)
  const system = normalizeWidgetAppSystem(req.system)
  const { messages, chars } = normalizeWidgetAppMessages(req.messages)
  const maxTokens = normalizeWidgetAppMaxTokens(req.maxTokens)

  let gate: Awaited<ReturnType<typeof openCreditGateForUser>>
  try {
    gate = await openCreditGateForUser(userId, {
      model,
      maxTokens,
      inputCap: estimateTokens(chars + system.length),
      rounds: 1,
      kind: 'widget-app',
      route: '_wa/ai/chat',
      minOutputTokens: 16,
      activity: {
        widgetId: deployment.widget_id,
        lineageId: deployment.lineage_id,
        deploymentId: deployment.id,
        invocationId: payload.j,
        kind: 'backend-chat',
        event
      }
    })
  } catch (err) {
    const statusCode = (err as { statusCode?: number })?.statusCode
    if (statusCode === 402) throw await pauseDeploymentForCredits(supabase, deployment)
    throw new WaRefusal(503, 'billing is temporarily unavailable', 'unavailable')
  }

  const client = platformClient(apiKey)
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model,
      max_tokens: Math.min(maxTokens, gate.cappedMaxTokens),
      // ctx.ai.chat runs without thinking; on a model that cannot switch it off, as
      // little as it allows, so the answer fits the max_tokens the backend asked for.
      ...quietThinkingParams(model),
      ...(system ? { system } : {}),
      messages: messages as unknown as Anthropic.MessageParam[]
    })
  } catch (err) {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    // Operator-side provider failures are classified (and logged) once; the
    // backend reads the stable marker, never the provider's own wording.
    const mapped = upstreamAiError(err, '_wa/ai/chat') as { statusMessage?: string; message: string }
    throw new WaRefusal(200, mapped.statusMessage ?? mapped.message, 'upstream')
  }

  const usage = usageFromMessage(message) ?? zeroUsage()
  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
  await gate.finish({
    usage,
    outChars: text.length,
    label: `${manifest.name} · ai.chat`,
    details: { stopReason: message.stop_reason ?? null, trigger: payload.t }
  })
  await bumpWidgetAppAiUsage(supabase, deployment, payload.t, totalTokens(usage))
  await recordWidgetAppUsageDoc(supabase, deployment, { model, usage, op: 'ai.chat' })

  return { text, stopReason: message.stop_reason ?? null, model, usage }
}))
