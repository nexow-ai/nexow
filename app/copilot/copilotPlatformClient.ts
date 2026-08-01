// Platform-mode transport for the Copilot, shaped as an `AnthropicLike` client so the
// agent loop (runCopilotAgentLoop) runs UNCHANGED in both modes. Private mode hands it
// a real browser Anthropic SDK client; platform mode hands it this adapter.
//
// Instead of talking to api.anthropic.com with the user's key, `.messages.stream()`
// POSTs the request to the credit-gated Nexow route (server/api/copilot/stream.post.ts)
// and reads back newline-delimited JSON (NDJSON): each line is one raw Anthropic stream
// event (yielded to the loop), and a trailing `{ type:'__final', message }` frame
// carries the authoritative final message that `finalMessage()` resolves.
//
// DOM-free apart from fetch/ReadableStream (both standard), so it stays unit-testable
// with a fake fetch. A 402 → InsufficientCreditsError; a 401 → AuthRequiredError
// (same contracts as the codegen platform transport).

import { InsufficientCreditsError, AuthRequiredError, aiTransportError } from '~/codegen/credits'
import type { AnthropicLike } from './copilotAgentLoop'

const ENDPOINT = '/api/copilot/stream'

interface FinalFrame {
  content?: unknown[]
  stop_reason?: string | null
  usage?: unknown
}

/** Build an AnthropicLike whose stream() proxies through the Nexow platform route.
 *  `endpoint` lets other loop-driven features (Agents) reuse the adapter against
 *  their own credit-gated route so spend books under their own usage kind. */
export function createPlatformAnthropic(endpoint: string = ENDPOINT): AnthropicLike {
  return {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        let finalMsg: FinalFrame | null = null

        async function* iterate(): AsyncGenerator<Record<string, unknown>> {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(args),
            signal: options?.signal
          })
          if (res.status === 402) {
            const payload = await res.json().catch(() => ({}) as Record<string, unknown>)
            const data = payload as { data?: { balance?: number }; balance?: number }
            throw new InsufficientCreditsError(Number(data?.data?.balance ?? data?.balance ?? 0))
          }
          if (res.status === 401) {
            throw new AuthRequiredError()
          }
          if (!res.ok || !res.body) {
            throw await aiTransportError(res, 'Copilot request failed')
          }

          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ''
          const handle = function* (raw: string): Generator<Record<string, unknown>> {
            const trimmed = raw.trim()
            if (!trimmed) return
            const obj = JSON.parse(trimmed) as Record<string, unknown>
            if (obj.type === '__final') finalMsg = (obj.message ?? null) as FinalFrame | null
            else yield obj
          }

          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let nl: number
            while ((nl = buf.indexOf('\n')) >= 0) {
              const rawLine = buf.slice(0, nl)
              buf = buf.slice(nl + 1)
              yield* handle(rawLine)
            }
          }
          buf += decoder.decode()
          yield* handle(buf)

          // The route always closes a successful body with the `__final` frame. A clean
          // EOF without it means the stream was cut upstream (Workers/proxy drop, or a
          // server error raised after the 200 headers were already sent) — without this
          // check a truncated turn is indistinguishable from a successful empty one and
          // the UI shows "thinking" then silence.
          if (finalMsg === null) {
            throw new Error('The Copilot stream was interrupted before the answer completed. Please retry.')
          }
        }

        const gen = iterate()
        return {
          [Symbol.asyncIterator]() {
            return gen
          },
          async finalMessage() {
            // The loop always fully iterates the stream before calling this, so the
            // `__final` frame has been seen. Fall back to an empty end_turn if a caller
            // asks without draining (keeps the contract total).
            return (finalMsg ?? { content: [], stop_reason: 'end_turn' }) as never
          }
        }
      }
    }
  } as AnthropicLike
}
