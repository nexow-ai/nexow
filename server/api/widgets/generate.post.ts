// AI codegen proxy. Keeps the Anthropic key server-side and streams the generated
// widget module source back to the browser as plain text.
//
// Generation runs through the shared widget tool loop (the same one private/BYOK
// mode runs in the browser), so the model can pull deep venue references on demand
// via get_venue_doc — read here from the Nitro server-asset docs tree. Intermediate
// tool-call turns are separated from the final code by a turn-reset marker the
// client transport strips.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_CONTRACT_PROMPT, buildGenerationPrompt, type GenProvider } from '../../../app/utils/widgetContract'
import { runWidgetToolLoop, WIDGET_DOC_TOOLS } from '../../../app/utils/widgetToolLoop'
import { loadServerDoc } from '../../utils/connectionDocs'

interface GenerateBody {
  prompt?: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
}

// Mirror of the client cap (useWidgetAI) so a doc reads the same length whichever
// side runs the loop.
const MAX_DOC_CHARS = 16000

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
    providers: body?.providers,
    docIndex: body?.docIndex
  })

  // Only the doc paths the client advertised are readable, and only from the
  // bundled docs tree (storage can't escape its mount) — so a tool call can't be
  // steered at arbitrary server files.
  const allowed = new Set((body?.docIndex ?? []).flatMap((d) => d.paths ?? []))
  const hasDocs = allowed.size > 0
  const executeTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        if (!hasDocs) {
          // No retrieval possible — stream a single turn live, token by token.
          const ms = client.messages.stream({
            model: 'claude-opus-4-8',
            max_tokens: 64000,
            thinking: { type: 'adaptive' },
            system: WIDGET_CONTRACT_PROMPT,
            messages: [{ role: 'user', content: userContent }]
          })
          ms.on('text', (delta) => controller.enqueue(encoder.encode(delta)))
          await ms.finalMessage()
        } else {
          // Retrieval may take several tool turns; the loop buffers them and yields
          // only the final code, which we send once (no intermediate flashes).
          const code = await runWidgetToolLoop({
            client: client as never,
            model: 'claude-opus-4-8',
            maxTokens: 64000,
            thinking: true,
            system: WIDGET_CONTRACT_PROMPT,
            userContent,
            tools: WIDGET_DOC_TOOLS,
            executeTool
          })
          controller.enqueue(encoder.encode(code))
        }
        controller.close()
      } catch (err) {
        controller.error(err)
      }
    }
  })
})
