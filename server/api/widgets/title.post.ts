// Auto-naming proxy. Given a widget's first prompt, returns a short, human title
// for it. Keeps the Anthropic key server-side and uses a small/fast model since
// the task is trivial compared to codegen.

import type Anthropic from '@anthropic-ai/sdk'
import { NAME_AND_ICON_MAX_TOKENS, NAME_AND_ICON_SYSTEM_PROMPT, TITLE_MODEL, TITLE_REQUEST_OPTIONS, parseNameAndIcon } from '../../../app/codegen/titleContract'
import { usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { validateTitleBody } from '../../utils/requestGuards'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { gateActivityFor } from '../../utils/widgetActivity'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { requireUserId } from '../../utils/requestUser'

interface TitleBody {
  prompt?: string
  /** The widget the spend belongs to (its Stats tab). */
  widgetId?: string
}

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

  const client = platformClient(apiKey)
  let message: Anthropic.Message
  try {
    message = await client.messages.create({
      model: TITLE_MODEL,
      max_tokens: gate.cappedMaxTokens,
      ...TITLE_REQUEST_OPTIONS,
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
