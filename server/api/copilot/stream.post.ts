// Copilot platform-mode transport. Keeps the operator's Anthropic key server-side
// and streams ONE assistant turn back to the browser as newline-delimited JSON
// (NDJSON) of the raw Anthropic stream events, followed by a `__final` frame.
//
// Unlike the codegen proxy (server/api/widgets/generate.post.ts), the Copilot's tool
// loop runs in the BROWSER — its tools touch IndexedDB, live connections and the
// order-confirm dialog, which only exist client-side. So this route is deliberately
// thin: it does not execute tools and it does not own the loop. Each loop round is a
// separate POST here; the client re-sends the growing message history with any
// tool_result appended. web_search is Anthropic's server tool and resolves within a
// turn (billed to the operator key — see the note on credits below).
//
// Credits: each turn is metered like codegen — reserve worst-case before the call,
// settle the real token usage after (two-phase, clamped to the hold). NOTE: the
// web_search per-request surcharge is NOT captured by token usage, so an operator who
// enables platform mode (NEXOW_PLATFORM_CODEGEN) eats that surcharge; credits bill
// tokens only, consistent with the rest of the platform path.

import {
  COPILOT_MAX_TOKENS,
  isAdaptiveCopilotModel
} from '../../../app/copilot/copilotContract'
import { addUsage, usageFromMessage, zeroUsage } from '../../../app/codegen/usage'
import { CODEGEN_TIMEOUT_MS } from '../../utils/requestGuards'
import { requireDirectCallers } from '../../utils/anthropicServerTools'
import { failAiNdjsonStream } from '../../utils/aiStreamFrames'
import { estimateTokens, openCreditGate } from '../../utils/billing/credits'
import { platformAiKey, platformClient } from '../../utils/platformAi'
import { resolveNexowModel } from '~/ai/models'
import { requireUserId } from '../../utils/requestUser'

interface StreamBody {
  model?: string
  messages?: unknown[]
  system?: unknown
  tools?: unknown[]
  thinking?: Record<string, unknown>
  output_config?: Record<string, unknown>
  max_tokens?: number
}

/** Short ledger label from the last user turn's text (for the credit history row). */
function labelFromMessages(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown }
    if (m?.role !== 'user') continue
    if (typeof m.content === 'string') return m.content.slice(0, 200)
    if (Array.isArray(m.content)) {
      const text = m.content.find((b) => (b as { type?: string })?.type === 'text') as { text?: string } | undefined
      if (text?.text) return text.text.slice(0, 200)
    }
    break
  }
  return 'Copilot'
}

export default defineEventHandler(async (event) => {
  // Strangers are refused before their input is read; the credit gate below checks again (memoized).
  await requireUserId(event, 'Sign in to use platform AI')
  const apiKey = platformAiKey(event)
  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'AI platform key not configured (set NUXT_OPENROUTER_API_KEY)' })
  }

  const body = await readBody<StreamBody>(event)
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (!messages.length) {
    throw createError({ statusCode: 400, statusMessage: 'Missing messages' })
  }

  // Honor the user's model choice from the Copilot picker; reject anything outside the
  // allow-list so the body can't pin an arbitrary/expensive model.
  const model = resolveNexowModel(body?.model)

  // The reasoning knobs are generation-specific and a mismatch is a hard 400, so the
  // relay re-checks them against the model it actually resolved: Haiku 4.5 rejects
  // `output_config.effort` and adaptive thinking. A stale client bundle that still
  // sends either gets a working (if unthinking) turn rather than a failed one.
  const adaptive = isAdaptiveCopilotModel(model)
  const thinking = adaptive || body?.thinking?.type !== 'adaptive' ? body?.thinking : undefined
  const outputConfig = adaptive ? body?.output_config : undefined

  const client = platformClient(apiKey)
  const label = labelFromMessages(messages)

  // Reserve credits before spending the operator's key. One POST = one assistant turn
  // (rounds: 1); the client drives further rounds with fresh POSTs. Size the input
  // reserve from the serialized history + system we're about to send.
  const inputChars = JSON.stringify(messages).length + JSON.stringify(body?.system ?? '').length
  // With thinking enabled the turn must afford the reasoning AND an answer: on the
  // fixed-budget models the API hard-400s when budget_tokens ≥ max_tokens, and on the
  // adaptive ones a tiny cap gets fully consumed by thinking (stop_reason max_tokens,
  // zero text — the "thinks then goes silent" turn). Refuse with a 402 instead.
  const fixedThinkingBudget = typeof thinking?.budget_tokens === 'number' ? thinking.budget_tokens : 0
  const gate = await openCreditGate(event, {
    model,
    maxTokens: COPILOT_MAX_TOKENS,
    inputCap: estimateTokens(inputChars),
    rounds: 1,
    kind: 'copilot',
    route: '/api/copilot/stream',
    minOutputTokens: thinking ? Math.max(1024, fixedThinkingBudget + 256) : 256
  })

  setHeader(event, 'content-type', 'application/x-ndjson; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  // Abort the Anthropic call when the consumer disconnects (stream cancel) or after
  // the overall timeout, so an abandoned turn can't keep burning the operator's key.
  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  let usage = zeroUsage()
  let outChars = 0
  const encoder = new TextEncoder()
  const line = (obj: unknown) => encoder.encode(JSON.stringify(obj) + '\n')

  return new ReadableStream({
    async start(controller) {
      try {
        // Pass-through proxy: forward the browser-built Messages request verbatim. The
        // shape is validated enough upstream (model allow-list + middleware body cap),
        // so cast the relayed body to the SDK's stream params in one place. `temperature`
        // is deliberately NOT relayed — the models we allow reject a non-default one, so
        // a stale client bundle that still sends it gets a working turn, not a 400.
        const streamArgs = {
          model,
          max_tokens: gate.cappedMaxTokens,
          ...(thinking ? { thinking } : {}),
          ...(outputConfig ? { output_config: outputConfig } : {}),
          ...(body?.system != null ? { system: body.system } : {}),
          messages,
          // Server tools get `allowed_callers: ['direct']` filled in: the _20260209
          // generation defaults to code-execution callers, which Haiku 4.5 rejects with
          // a hard 400 — a stale client bundle must not take the turn down with it.
          ...(Array.isArray(body?.tools) && body.tools.length ? { tools: requireDirectCallers(body.tools) } : {})
        } as Parameters<typeof client.messages.stream>[0]
        const stream = client.messages.stream(streamArgs, { signal: ac.signal })

        // Forward every raw stream event verbatim as one NDJSON line — the browser's
        // agent loop parses exactly the events it would get from Anthropic directly.
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') outChars += ev.delta.text.length
          controller.enqueue(line(ev))
        }

        const message = await stream.finalMessage()
        usage = addUsage(usage, usageFromMessage(message) ?? zeroUsage())
        // Settle the real usage BEFORE closing the stream (post-close async work can be
        // dropped on Workers).
        await gate.finish({ usage, outChars, label })
        // The authoritative final message (content + stop_reason + usage) — the client
        // adapter resolves finalMessage() from this frame.
        controller.enqueue(line({ type: '__final', message: { content: message.content, stop_reason: message.stop_reason, usage: message.usage } }))
        controller.close()
      } catch (err) {
        if (!cancelled) {
          // Settle first (zero usage → the hold is released in full, nothing billed),
          // then surface a mapped error: an operator-side outage must not reach the
          // user as "your credit balance is too low".
          await gate.finish({ usage, outChars, label })
          // The error goes IN BAND as a terminal `__error` frame, not through
          // controller.error(). By now the route has answered 200 and the status is
          // unsendable, so erroring the stream just truncated the body — and a
          // truncated NDJSON stream carries no `__final`, which the adapter used to
          // resolve as an empty end_turn. The Copilot then rendered a blank answer
          // for what was really an upstream outage.
          failAiNdjsonStream(controller, err, '/api/copilot/stream')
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
