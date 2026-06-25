// AI codegen proxy. Keeps the Anthropic key server-side and streams the generated
// widget module source back to the browser as plain text.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_CONTRACT_PROMPT, buildGenerationPrompt } from '../../../app/utils/widgetContract'

interface GenerateBody {
  prompt?: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: { id: string; name: string; connected: boolean; brief?: string }[]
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

  const body = await readBody<GenerateBody>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) {
    throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  }

  const client = new Anthropic({ apiKey })
  const userContent = buildGenerationPrompt({
    prompt,
    previousCode: body?.previousCode,
    history: body?.history,
    providers: body?.providers
  })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        const ms = client.messages.stream({
          model: 'claude-opus-4-8',
          max_tokens: 64000,
          thinking: { type: 'adaptive' },
          system: WIDGET_CONTRACT_PROMPT,
          messages: [{ role: 'user', content: userContent }]
        })
        ms.on('text', (delta) => controller.enqueue(encoder.encode(delta)))
        await ms.finalMessage()
        controller.close()
      } catch (err) {
        controller.error(err)
      }
    }
  })
})
