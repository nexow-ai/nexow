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

import {
  AiStreamInterruptedError,
  AuthRequiredError,
  InsufficientCreditsError,
  aiErrorFromFrame,
  aiTransportError
} from '~/codegen/credits'
import { stallGuarded } from '~/codegen/streamWatchdog'
import type { AnthropicLike } from './copilotAgentLoop'

const ENDPOINT = '/api/copilot/stream'

interface FinalFrame {
  content?: unknown[]
  stop_reason?: string | null
  usage?: unknown
}

/** The route's terminal failure frame. It exists because the route has already
 *  answered 200 by the time an upstream call can fail, so its status is unsendable —
 *  see server/utils/aiStreamFrames.ts. */
interface ErrorFrame {
  status?: number
  code?: string
  message?: string
}

/** Build an AnthropicLike whose stream() proxies through the Nexow platform route.
 *  `endpoint` lets other loop-driven features (Agents) reuse the adapter against
 *  their own credit-gated route so spend books under their own usage kind. */
export function createPlatformAnthropic(endpoint: string = ENDPOINT): AnthropicLike {
  return {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        let finalMsg: FinalFrame | null = null
        let failure: ErrorFrame | null = null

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

          // Stall-guarded: a black-holed connection never closes and never errors, so an
          // unguarded read() would hang forever — leaving the conversation permanently
          // 'streaming' and its composer locked (see codegen/streamWatchdog.ts).
          const reader = stallGuarded(res.body.getReader())
          const decoder = new TextDecoder()
          let buf = ''
          const handle = function* (raw: string): Generator<Record<string, unknown>> {
            const trimmed = raw.trim()
            if (!trimmed) return
            const obj = JSON.parse(trimmed) as Record<string, unknown>
            if (obj.type === '__final') finalMsg = (obj.message ?? null) as FinalFrame | null
            else if (obj.type === '__error') failure = obj as ErrorFrame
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

          // How the stream ENDED decides the turn. The route answers 200 the instant it
          // opens the stream, so anything that goes wrong afterwards can only be told to
          // us in the body: an `__error` frame when the route knew what happened, or
          // nothing at all when the connection itself died. Both used to end up at
          // finalMessage()'s empty-end_turn fallback, so an upstream outage rendered as a
          // blank Copilot answer — successful-looking, unretryable, and silent.
          //
          // AiStreamInterruptedError supersedes the plain Error dev raised here: it is the
          // same "clean EOF with no __final" condition, typed so the panel can translate it
          // and offer a retry instead of printing a sentence at the user.
          if (failure) throw aiErrorFromFrame(failure, 'Copilot request failed')
          if (!finalMsg) throw new AiStreamInterruptedError()
        }

        const gen = iterate()
        return {
          [Symbol.asyncIterator]() {
            return gen
          },
          async finalMessage() {
            // The loop always fully iterates the stream before calling this, so by now
            // iterate() has either seen `__final` or thrown. Asking without draining is a
            // caller bug, and answering it with an empty end_turn — as this used to —
            // silently turns a broken turn into a blank, "successful" answer.
            if (!finalMsg) throw new AiStreamInterruptedError()
            return finalMsg as never
          }
        }
      }
    }
  } as AnthropicLike
}
