// Auto-naming proxy. Given a widget's first prompt, returns a short, human title
// for it. Keeps the Anthropic key server-side and uses a small/fast model since
// the task is trivial compared to codegen.

import Anthropic from '@anthropic-ai/sdk'

interface TitleBody {
  prompt?: string
}

// Keep titles short by design: a few words, no surrounding quotes/punctuation.
const TITLE_SYSTEM_PROMPT = [
  'You name dashboard widgets. Given a description of a widget, reply with a short,',
  'human-friendly title for it — a few words at most (ideally 2–4, never more than 5).',
  'Use Title Case. Do not add quotes, punctuation, a trailing period, or any',
  'explanation. Reply with the title only.'
].join(' ')

/** Trim the model output down to a clean, short title. */
export function sanitizeTitle(raw: string): string {
  // Collapse to the first line, then strip wrapping quotes and trailing sentence
  // punctuation (in either order, e.g. `"Title."`).
  let title = (raw.trim().split('\n')[0] ?? '').trim()
  title = title.replace(/^["'`]+/, '').replace(/["'`.!?]+$/, '').trim()
  // Hard cap as a safety net against an over-long response.
  if (title.length > 48) title = title.slice(0, 48).trim()
  return title
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  const apiKey = config.anthropicApiKey || process.env.ANTHROPIC_API_KEY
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

  const client = new Anthropic({ apiKey })
  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 32,
    system: TITLE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: prompt }]
  })

  const text = message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')

  return { title: sanitizeTitle(text) }
})
