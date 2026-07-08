// AI codegen proxy. Keeps the Anthropic key server-side and streams the generated
// widget module source back to the browser as plain text.
//
// Generation runs through the shared widget tool loop (the same one private/BYOK
// mode runs in the browser), so the model can pull deep venue references on demand
// via get_venue_doc — read here from the Nitro server-asset docs tree. Intermediate
// tool-call turns are separated from the final code by a turn-reset marker the
// client transport strips.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_CONTRACT_PROMPT, buildGenerationPrompt, type GenProvider } from '../../../app/codegen/widgetPrompt'
import { runWidgetToolLoop, WIDGET_DOC_TOOLS } from '../../../app/codegen/widgetToolLoop'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel } from '../../../app/codegen/config'
import { CODEGEN_MAX_TOKENS } from '../../../app/codegen/config'
import { addUsage, encodeUsageTrailer, totalTokens, zeroUsage } from '../../../app/codegen/usage'
import { loadServerDoc } from '../../utils/connectionDocs'
import { CODEGEN_TIMEOUT_MS, validateWidgetGenerateBody } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'

interface GenerateBody {
  prompt?: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  model?: string
}

// Mirror of the client cap (useWidgetAI) so a doc reads the same length whichever
// side runs the loop.
const MAX_DOC_CHARS = 16000
const TURN_RESET = '\f'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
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

  // Per-field size caps: reject a single oversized field that slipped under the
  // middleware's total byte cap before it inflates the (key-spending) Opus call.
  const violation = validateWidgetGenerateBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // Honor the user's model choice (platform mode forwards it); fall back to the
  // default and reject anything not in our allow-list so the body can't pin an
  // arbitrary/expensive model.
  const model = body?.model && isCodegenModel(body.model) ? body.model : DEFAULT_CODEGEN_MODEL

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

  // Abort the Anthropic call when the consumer goes away (ReadableStream.cancel,
  // fired on browser disconnect) or after an overall timeout, so an abandoned or
  // stalled generation can't keep burning tokens with no reader.
  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      try {
        // Stream live token-by-token. With no docs it's a single turn; with docs the
        // loop may take tool turns first (silent per the contract), then stream the
        // final code. A turn-reset marker separates turns as a safety net.
        let usage = zeroUsage()
        await runWidgetToolLoop({
          client: client as never,
          model,
          maxTokens: CODEGEN_MAX_TOKENS,
          thinking: true,
          system: WIDGET_CONTRACT_PROMPT,
          userContent,
          tools: hasDocs ? WIDGET_DOC_TOOLS : [],
          executeTool,
          signal: ac.signal,
          onTurnBoundary: () => controller.enqueue(encoder.encode(TURN_RESET)),
          onDelta: (delta) => controller.enqueue(encoder.encode(delta)),
          onUsage: (u) => { usage = addUsage(usage, u) }
        })
        // Total spend (all turns) rides at the end of the stream behind the usage
        // marker — the client transport strips it and records the accounting event.
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        controller.close()
      } catch (err) {
        // On a client-disconnect cancel the stream is already torn down, so only
        // surface the error (timeout / upstream failure) when we're still live.
        if (!cancelled) controller.error(err)
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
    }
  })
})
