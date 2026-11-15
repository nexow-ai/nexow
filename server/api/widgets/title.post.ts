// Auto-naming proxy. Given a widget's first prompt, returns a short, human title
// for it. Keeps the Anthropic key server-side and uses a small/fast model since
// the task is trivial compared to codegen.

import Anthropic from '@anthropic-ai/sdk'
import { NAME_AND_ICON_MAX_TOKENS, NAME_AND_ICON_SYSTEM_PROMPT, TITLE_MODEL, parseNameAndIcon } from '../../../app/codegen/titleContract'
import { usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { validateTitleBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { gateActivityFor } from '../../utils/widgetActivity'

interface TitleBody {
  prompt?: string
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

  const body = await readBody<TitleBody>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) {
    throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  }

  const violation = validateTitleBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // Reserve credits before spending the operator's key. Tiny (Haiku, ≤64 tokens), but
  // still metered so platform-mode usage is fully accounted. Settle the real usage
  // after the call; release (full refund) if the call fails.
  const gate = await openCreditGate(event, {
    model: TITLE_MODEL,
    maxTokens: NAME_AND_ICON_MAX_TOKENS,
    inputCap: estimateTokens(prompt.length + NAME_AND_ICON_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'title',
    route: '/api/widgets/title',
    ...gateActivityFor(body?.widgetId, 'title', event)
  })

  const client = new Anthropic({ apiKey })
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model: TITLE_MODEL,
      max_tokens: gate.cappedMaxTokens,
      // The icon is picked in the same call (~/widgets/iconChoice): line 1 is still the
      // title, so every caller that only wants a name reads it exactly as before.
      system: NAME_AND_ICON_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }]
    })
  } catch (err) {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    throw err
  }

  const usage = usageFromMessage(message) ?? zeroUsage()
  await gate.finish({ usage, label: prompt })

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')

  // Usage rides along so the client can record the (small) title spend in the
  // account's token-usage history. The title falls back to the prompt's own words
  // when the model answered with a refusal instead of a name — the route's job is
  // to return something nameable, never a sentence about why it can't.
  //
  // `icon` is a CHOICE (a symbol on a colour from the editors' own lists), absent when the
  // model named something off-list. Older clients and the phone ignore it.
  const named = parseNameAndIcon(text, prompt)
  return {
    title: named.title,
    ...(named.icon ? { icon: named.icon } : {}),
    usage: usageFromMessage(message) ?? undefined
  }
})
