// LEGACY agents platform-mode transport — superseded by /api/agents/stream (the
// NDJSON per-round proxy behind the tool loop). Kept one release as a fallback for
// stale client bundles that still POST here; delete once those age out.
//
// Streams ONE agent chat turn back to the browser as plain text, with a usage trailer
// (USAGE_MARKER + JSON) appended after the last text byte — the same shape the codegen
// proxy uses, so the client reads it with splitUsageTrailer. No tools on this route
// (it predates the loop), so the stream is just text.
//
// Credits: metered exactly like the other platform routes — reserve worst-case before the
// call, settle the real token usage after (two-phase, clamped to the hold). In private/
// BYOK mode the browser talks to Anthropic directly (see useAgentRun) and this route is
// never hit.

import Anthropic from '@anthropic-ai/sdk'
import { AGENT_RUN_MAX_TOKENS, DEFAULT_AGENT_RUN_MODEL } from '../../../app/agents/runContract'
import { isAgentModel } from '../../../app/agents/contract'
import { cachedSystem } from '../../../app/codegen/config'
import { encodeUsageTrailer, totalTokens, usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS } from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { estimateTokens, openCreditGate } from '../../utils/billing/credits'

interface RunBody {
  model?: string
  system?: string
  messages?: { role: 'user' | 'assistant'; content: string }[]
}

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)' })
  }

  const body = await readBody<RunBody>(event)
  const messages = Array.isArray(body?.messages)
    ? body.messages.filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    : []
  if (!messages.length) throw createError({ statusCode: 400, statusMessage: 'Missing messages' })

  // Honour the agent's model choice but reject anything outside the allow-list so the body
  // can't pin an arbitrary/expensive model.
  const model = body?.model && isAgentModel(body.model) ? body.model : DEFAULT_AGENT_RUN_MODEL
  const system = typeof body?.system === 'string' ? body.system : ''

  // Reserve credits before spending the operator's key. One POST = one agent turn.
  const inputChars = JSON.stringify(messages).length + system.length
  const gate = await openCreditGate(event, {
    model,
    maxTokens: AGENT_RUN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars),
    rounds: 1,
    kind: 'agent',
    route: '/api/agents/run'
  })

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  let usage = zeroUsage()
  let outChars = 0
  const label = messages[messages.length - 1]?.content.slice(0, 200) ?? 'Agent'
  const encoder = new TextEncoder()

  return new ReadableStream({
    async start(controller) {
      try {
        const client = new Anthropic({ apiKey })
        const stream = client.messages.stream(
          {
            model,
            max_tokens: gate.cappedMaxTokens,
            ...(system ? { system: cachedSystem(system) } : {}),
            messages
          },
          { signal: ac.signal }
        )
        stream.on('text', (delta) => {
          outChars += delta.length
          controller.enqueue(encoder.encode(delta))
        })
        const message = await stream.finalMessage()
        usage = usageFromMessage(message) ?? zeroUsage()
        // Settle the real usage BEFORE closing the stream (post-close async work can be
        // dropped on Workers), then append the usage trailer for the client to record.
        await gate.finish({ usage, outChars, label })
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        controller.close()
      } catch (err) {
        if (!cancelled) {
          await gate.finish({ usage, outChars, label })
          controller.error(err)
        }
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
      const p = gate.finish({ usage, outChars, label })
      event.waitUntil?.(p)
    }
  })
})
