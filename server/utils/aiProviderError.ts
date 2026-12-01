// Translate an upstream Anthropic failure into something safe to hand the browser.
//
// The provider's own wording CANNOT be forwarded verbatim. When the operator's
// Anthropic account runs out of funds the API replies "Your credit balance is too low
// to access the Anthropic API" — which, relayed to a signed-in user, reads as if THEIR
// Nexow credits were gone. They aren't: the credit hold is released and nothing is
// billed (see openCreditGate.finish). Operator-side failures — billing, a bad or
// revoked key — are ours to fix, so they surface as a 503 the UI can phrase honestly,
// and they're logged loudly server-side where the operator will actually see them.
//
// Genuine request-shape rejections (a 400 that ISN'T billing) keep the provider's
// message: those are OUR bugs — a rejected `temperature`, adaptive thinking on a model
// that predates it — and the detail is exactly what makes them fixable.

import { createError } from 'h3'
import { CodegenOutputTruncatedError } from '../../app/codegen/credits'

/** The provider says the ACCOUNT BEHIND THE KEY is out of money — not the user. */
const OUT_OF_FUNDS = /credit balance is too low|billing|insufficient.*quota|exceeded your current quota/i

/** Status the browser sees for an operator-side outage (billing, bad key, provider down). */
export const AI_PROVIDER_UNAVAILABLE = 'ai_provider_unavailable'
/** The provider rate-limited the operator's key. */
export const AI_PROVIDER_RATE_LIMITED = 'ai_provider_rate_limited'

interface ProviderError {
  status?: number
  message?: string
}

/**
 * The mapped failure as plain data: `status` is what the route WOULD have answered,
 * `code` the machine-readable reason, `message` the human detail (only ever set for
 * failures that are ours, never the provider's misleading billing wording).
 *
 * Exists because a streaming route has already answered 200 by the time an upstream
 * call fails, so the status is unsendable — the frame is written into the stream
 * body instead and re-typed client-side (see app/codegen/credits.aiErrorFromFrame).
 */
export interface AiErrorFrame {
  status: number
  code?: string
  message?: string
  /** Present on insufficient_credits so the client can refresh the displayed balance. */
  balance?: number
}

/** The single mapping both `upstreamAiError` (pre-stream) and the in-band error
 *  frames (post-header) share, so the two can never disagree about what a given
 *  upstream failure means. `route` only tags the server-side log. */
export function aiErrorFrame(err: unknown, route: string): AiErrorFrame {
  const e = (err ?? {}) as ProviderError & {
    statusCode?: number
    statusMessage?: string
    data?: { error?: string; balance?: number }
  }
  // Anthropic SDK errors carry `status`; H3 createError() carries `statusCode`.
  // Streaming routes may hit either — credit-gate / auth failures are H3, upstream
  // provider failures are SDK — and once headers are out both travel as the same
  // in-band frame, so the mapping must accept both shapes.
  const status =
    typeof e.status === 'number' && e.status > 0
      ? e.status
      : typeof e.statusCode === 'number' ? e.statusCode : 0
  const message = typeof e.message === 'string' ? e.message : ''
  const statusMessage = typeof e.statusMessage === 'string' ? e.statusMessage : ''

  // H3 createError() vs Anthropic SDK APIError: both can surface as status 401, but
  // they mean opposite things (our auth wall vs a rejected operator key). Prefer the
  // SDK's own `status` field when present; otherwise treat statusCode as H3.
  const fromH3 = typeof e.status !== 'number' && typeof e.statusCode === 'number'

  // User-credit / auth failures thrown AFTER the stream answered 200 (widget generate
  // opens the stream before reserving, so a 402 can no longer ride as HTTP status).
  // An SDK 402 is OpenRouter saying the OPERATOR's account is out of credits — not
  // the user (handled below with the other operator failures).
  if ((status === 402 && fromH3) || statusMessage === 'insufficient_credits' || e.data?.error === 'insufficient_credits') {
    return { status: 402, code: 'insufficient_credits', balance: Number(e.data?.balance ?? 0) }
  }
  if (fromH3 && status === 401) {
    return { status: 401, code: 'auth_required' }
  }

  // The model hit its output cap mid-answer with code in flight. Ours, not the
  // provider's: the call succeeded, we simply cannot trust what it produced. It
  // needs its own code because it is the one failure here that a plain retry
  // CANNOT fix — the same request re-runs into the same cap — so the UI has to
  // say "ask for a smaller change" rather than offer Retry (see the client's
  // aiErrorFromFrame). Logged at warn: it is a user-reachable limit, not a bug.
  if (err instanceof CodegenOutputTruncatedError) {
    console.warn(`[ai] ${route}: output cap reached mid-answer — discarded a truncated module.`)
    return { status: 422, code: 'codegen_output_truncated' }
  }

  // Out of funds, or a key the provider won't accept: the operator must act. Never
  // blame the user's credits for it.
  if ((status === 400 && OUT_OF_FUNDS.test(message)) || status === 402 || status === 401 || status === 403) {
    const why = status === 400 || status === 402
      ? 'the OpenRouter account behind the API key is OUT OF CREDITS'
      : 'the OpenRouter API key was rejected (invalid, revoked, or lacking permission)'
    console.error(
      `[ai] ${route}: upstream call failed — ${why}. Platform mode spends the OPERATOR's key ` +
      `(NUXT_OPENROUTER_API_KEY); top it up or fix it at openrouter.ai/settings. No user credits were charged.`
    )
    return { status: 503, code: AI_PROVIDER_UNAVAILABLE }
  }

  // Logged like the rest: a shared operator key hitting Anthropic's per-minute limits
  // is one of the FASTEST ways a turn can die (a few hundred ms), and until the
  // failure had a channel to travel on it reached the user as nothing at all. The
  // operator needs to be able to see it in the logs to raise the limit.
  if (status === 429) {
    console.error(`[ai] ${route}: upstream rate-limited the operator key (429). No user credits were charged.`)
    return { status: 429, code: AI_PROVIDER_RATE_LIMITED }
  }

  // 5xx (including 529 "overloaded") — transient on the provider's side.
  if (status >= 500) {
    console.error(`[ai] ${route}: upstream call failed with ${status}`, message || err)
    return { status: 503, code: AI_PROVIDER_UNAVAILABLE }
  }

  // Anything else (a request WE built wrong, a transport failure) keeps its detail:
  // it's a bug on our side and the message is what makes it diagnosable.
  console.error(`[ai] ${route}: generation failed`, err)
  return { status: status || 500, message: message || String(err) }
}

/**
 * Map an upstream error to an H3 error. `route` only tags the server-side log.
 * Returns (rather than throws) so a handler can pass it to controller.error().
 *
 * Only usable BEFORE the response headers go out. Once a route has opened its
 * stream, use `aiErrorFrame` and write the frame into the body instead — erroring
 * the stream there sends no status at all, just a truncated 200.
 */
export function upstreamAiError(err: unknown, route: string): Error {
  const frame = aiErrorFrame(err, route)
  if (frame.code) return createError({ statusCode: frame.status, statusMessage: frame.code })
  return err instanceof Error ? err : new Error(String(err))
}
