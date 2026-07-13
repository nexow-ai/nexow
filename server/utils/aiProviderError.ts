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
 * Map an upstream error to an H3 error. `route` only tags the server-side log.
 * Returns (rather than throws) so stream handlers can pass it to controller.error().
 */
export function upstreamAiError(err: unknown, route: string): Error {
  const e = (err ?? {}) as ProviderError
  const status = typeof e.status === 'number' ? e.status : 0
  const message = typeof e.message === 'string' ? e.message : ''

  // Out of funds, or a key the provider won't accept: the operator must act. Never
  // blame the user's credits for it.
  if ((status === 400 && OUT_OF_FUNDS.test(message)) || status === 401 || status === 403) {
    const why = status === 400
      ? 'the Anthropic account behind the API key is OUT OF FUNDS'
      : 'the Anthropic API key was rejected (invalid, revoked, or lacking permission)'
    console.error(
      `[ai] ${route}: upstream call failed — ${why}. Platform mode spends the OPERATOR's key ` +
      `(NUXT_ANTHROPIC_API_KEY); top it up or fix it at console.anthropic.com. No user credits were charged.`
    )
    return createError({ statusCode: 503, statusMessage: AI_PROVIDER_UNAVAILABLE })
  }

  if (status === 429) {
    return createError({ statusCode: 429, statusMessage: AI_PROVIDER_RATE_LIMITED })
  }

  // 5xx (including 529 "overloaded") — transient on the provider's side.
  if (status >= 500) {
    return createError({ statusCode: 503, statusMessage: AI_PROVIDER_UNAVAILABLE })
  }

  // Anything else (a request WE built wrong, a transport failure) keeps its detail:
  // it's a bug on our side and the message is what makes it diagnosable.
  return err instanceof Error ? err : new Error(String(err))
}
