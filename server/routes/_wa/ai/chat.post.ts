// POST /_wa/ai/chat — `ctx.ai.chat({ model?, system?, messages, maxTokens? })`.
//
// One non-streaming completion on the platform key, metered against the
// DEPLOYER's credits: gate → call → settle, the title/summarize routes' lifecycle.
// Nothing streams back to a backend (it reads a value), so the SDK's plain
// `messages.create` is the right call and the usage object arrives with the
// message. A refused gate (402) pauses the deployment — see ai.ts.
//
// Result: `{ text, stopReason, model, usage }`.

import Anthropic from '@anthropic-ai/sdk'
import { defineEventHandler } from 'h3'
import { usageFromMessage, totalTokens, zeroUsage } from '~/codegen/usage'
import { estimateTokens, openCreditGateForUser } from '../../../utils/billing/credits'
import { upstreamAiError } from '../../../utils/aiProviderError'
import {
  bumpWidgetAppAiUsage,
  recordWidgetAppUsageDoc,
  normalizeWidgetAppMaxTokens,
  normalizeWidgetAppMessages,
  normalizeWidgetAppSystem,
  pauseDeploymentForCredits,
  resolveWidgetAppModel,
  widgetAppAnthropicKey
} from '../../../utils/widgetApps/ai'
import { WaRefusal, defineWaRoute } from '../../../utils/widgetApps/waAuth'

export default defineEventHandler(defineWaRoute('ai/chat', async ({ body, deployment, manifest, payload, userId, supabase }, event) => {
  const apiKey = widgetAppAnthropicKey(event)
  if (!apiKey) throw new WaRefusal(503, 'platform AI is not configured on this server', 'unavailable')

  const req = body.req && typeof body.req === 'object' && !Array.isArray(body.req) ? (body.req as Record<string, unknown>) : {}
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
      minOutputTokens: 16
    })
  } catch (err) {
    const statusCode = (err as { statusCode?: number })?.statusCode
    if (statusCode === 402) throw await pauseDeploymentForCredits(supabase, deployment)
    throw new WaRefusal(503, 'billing is temporarily unavailable', 'unavailable')
  }

  const client = new Anthropic({ apiKey })
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model,
      max_tokens: Math.min(maxTokens, gate.cappedMaxTokens),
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
  await gate.finish({ usage, outChars: text.length, label: `${manifest.name} · ai.chat` })
  await bumpWidgetAppAiUsage(supabase, deployment, payload.t, totalTokens(usage))
  await recordWidgetAppUsageDoc(supabase, deployment, { model, usage, op: 'ai.chat' })

  return { text, stopReason: message.stop_reason ?? null, model, usage }
}))
