// Discovery-metadata proxy. Given a widget's title, prompt and active code,
// returns {description, category, tags} for search-before-create and the
// marketplace cards. Keeps the Anthropic key server-side and uses a small/fast
// model — same shape as the auto-naming proxy.

import type Anthropic from '@anthropic-ai/sdk'
import { META_MODEL, META_SYSTEM_PROMPT, sanitizeWidgetMeta } from '../../../app/codegen/metaContract'
import { usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { gateActivityFor } from '../../utils/widgetActivity'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { requireUserId } from '../../utils/requestUser'

interface MetaBody {
  /** The widget being described, for its Stats tab. */
  widgetId?: string
  title?: string
  prompt?: string
  code?: string
}

const TITLE_CAP = 200
const PROMPT_CAP = 4000
const CODE_CAP = 16000

export default defineEventHandler(async (event) => {
  // Strangers are refused before their input is read; the credit gate below checks again (memoized).
  await requireUserId(event, 'Sign in to use platform AI')
  const apiKey = platformAiKey(event)
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'AI platform key not configured (set NUXT_OPENROUTER_API_KEY)'
    })
  }

  const body = await readBody<MetaBody>(event)
  const title = (body?.title ?? '').trim().slice(0, TITLE_CAP)
  const prompt = (body?.prompt ?? '').trim().slice(0, PROMPT_CAP)
  const code = (body?.code ?? '').trim().slice(0, CODE_CAP)
  if (!title && !prompt && !code) {
    throw createError({ statusCode: 400, statusMessage: 'Missing widget content' })
  }

  const user = [
    title ? `Title: ${title}` : '',
    prompt ? `Creation prompt:\n${prompt}` : '',
    code ? `Active source code:\n${code}` : ''
  ].filter(Boolean).join('\n\n')

  const gate = await openCreditGate(event, {
    model: META_MODEL,
    maxTokens: 256,
    inputCap: estimateTokens(user.length + META_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'title',
    route: '/api/widgets/meta',
    ...gateActivityFor(body?.widgetId, 'meta', event)
  })

  const client = platformClient(apiKey)
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model: META_MODEL,
      max_tokens: gate.cappedMaxTokens,
      system: META_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: user }]
    })
  } catch (err) {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    throw err
  }

  const usage = usageFromMessage(message) ?? zeroUsage()
  await gate.finish({ usage, label: title || prompt.slice(0, 80) })

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')

  const meta = sanitizeWidgetMeta(text)
  if (!meta) throw createError({ statusCode: 502, statusMessage: 'Model returned no usable metadata' })
  return { meta, usage: usageFromMessage(message) ?? undefined }
})
