// Auto-naming proxy. Given a widget's first prompt, returns a short, human title
// for it. Keeps the Anthropic key server-side and uses a small/fast model since
// the task is trivial compared to codegen.

import Anthropic from '@anthropic-ai/sdk'
import { TITLE_SYSTEM_PROMPT, TITLE_MODEL, sanitizeTitle } from '../../../app/codegen/titleContract'
import { usageFromMessage } from '../../../app/codegen/usage'
import { validateTitleBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'

interface TitleBody {
  prompt?: string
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

  const client = new Anthropic({ apiKey })
  const message = await client.messages.create({
    model: TITLE_MODEL,
    max_tokens: 32,
    system: TITLE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: prompt }]
  })

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')

  // Usage rides along so the client can record the (small) title spend in the
  // account's token-usage history.
  return { title: sanitizeTitle(text), usage: usageFromMessage(message) ?? undefined }
})
