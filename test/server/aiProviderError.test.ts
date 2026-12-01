// @vitest-environment node
// An operator-side outage must never reach the user as a billing message about THEIR
// credits — that's what made an exhausted operator key read as "your credit balance is
// too low" in the Copilot. These lock the mapping in.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { aiErrorFrame, upstreamAiError } from '~/../server/utils/aiProviderError'

/** An Anthropic SDK APIError carries `status` + the provider's message. */
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status })

const h3 = (err: Error) => err as Error & { statusCode?: number, statusMessage?: string }

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('upstreamAiError', () => {
  it('maps the operator being out of funds to a 503 — never the provider’s wording', () => {
    const mapped = h3(upstreamAiError(
      apiError(400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'),
      '/api/copilot/stream'
    ))
    expect(mapped.statusCode).toBe(503)
    expect(mapped.statusMessage).toBe('ai_provider_unavailable')
    // The user must not be told their balance is the problem.
    expect(JSON.stringify(mapped)).not.toMatch(/credit balance/i)
  })

  it('tells the OPERATOR what to do, in the server log', () => {
    upstreamAiError(apiError(400, 'Your credit balance is too low'), '/api/copilot/stream')
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/OUT OF CREDITS/))
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/NUXT_OPENROUTER_API_KEY/))
  })

  it("maps OpenRouter's 402 (the operator's account is empty) to a 503, never to the user's credits", () => {
    const mapped = h3(upstreamAiError(apiError(402, 'Insufficient credits'), '/api/copilot/stream'))
    expect(mapped.statusCode).toBe(503)
    expect(mapped.statusMessage).toBe('ai_provider_unavailable')
  })

  it.each([401, 403])('maps a rejected key (%i) to a 503', (status) => {
    const mapped = h3(upstreamAiError(apiError(status, 'invalid x-api-key'), '/api/copilot/stream'))
    expect(mapped.statusCode).toBe(503)
    expect(mapped.statusMessage).toBe('ai_provider_unavailable')
  })

  it('maps a rate limit to a 429', () => {
    const mapped = h3(upstreamAiError(apiError(429, 'rate_limit_error'), '/api/copilot/stream'))
    expect(mapped.statusCode).toBe(429)
    expect(mapped.statusMessage).toBe('ai_provider_rate_limited')
  })

  it.each([500, 529])('maps a provider outage (%i) to a 503', (status) => {
    const mapped = h3(upstreamAiError(apiError(status, 'overloaded_error'), '/api/copilot/stream'))
    expect(mapped.statusCode).toBe(503)
  })

  it('KEEPS the detail of a request WE built wrong — that detail is what fixes our bugs', () => {
    // e.g. the `temperature`-with-thinking and adaptive-thinking-on-Haiku rejections.
    const msg = '`temperature` may only be set to 1 when thinking is enabled or in adaptive mode'
    const mapped = h3(upstreamAiError(apiError(400, msg), '/api/copilot/stream'))
    expect(mapped.statusCode).toBeUndefined() // passed through, not remapped
    expect(mapped.message).toBe(msg)
  })

  it('passes a non-provider failure (a network error) through', () => {
    const boom = new Error('fetch failed')
    expect(upstreamAiError(boom, '/api/copilot/stream')).toBe(boom)
  })
})

// ────────────────────────────── the in-band frame ──────────────────────────────
//
// A streaming route has already answered 200 by the time an upstream call can fail,
// so `upstreamAiError`'s status is unsendable there — erroring the stream reports
// nothing and merely truncates the body, which the browser reads as a successful
// EMPTY response. `aiErrorFrame` is the same mapping as plain data, written INTO the
// stream so the client can re-type it. The two must never disagree.
describe('aiErrorFrame', () => {
  it('maps the operator being out of funds to a 503 frame carrying none of the wording', () => {
    const frame = aiErrorFrame(apiError(400, 'Your credit balance is too low'), '/api/copilot/stream')
    expect(frame).toEqual({ status: 503, code: 'ai_provider_unavailable' })
    expect(JSON.stringify(frame)).not.toMatch(/credit balance/i)
  })

  it.each([401, 403])('maps a rejected key (%i) to a 503 frame that never quotes the key', (status) => {
    const frame = aiErrorFrame(apiError(status, 'invalid x-api-key: sk-operator-key'), '/api/copilot/stream')
    expect(frame).toEqual({ status: 503, code: 'ai_provider_unavailable' })
    expect(JSON.stringify(frame)).not.toContain('sk-operator-key')
  })

  it('maps a rate limit to a 429 frame', () => {
    expect(aiErrorFrame(apiError(429, 'rate_limit_error'), '/api/copilot/stream'))
      .toEqual({ status: 429, code: 'ai_provider_rate_limited' })
  })

  it.each([500, 529])('maps a provider outage (%i) to a 503 frame', (status) => {
    expect(aiErrorFrame(apiError(status, 'overloaded_error'), '/api/copilot/stream'))
      .toMatchObject({ status: 503, code: 'ai_provider_unavailable' })
  })

  it('KEEPS the detail of a request WE built wrong', () => {
    const msg = '`temperature` may only be set to 1 when thinking is enabled'
    expect(aiErrorFrame(apiError(400, msg), '/api/widgets/generate')).toEqual({ status: 400, message: msg })
  })

  it('gives a status-less failure a 500 so the client always has something to type on', () => {
    expect(aiErrorFrame(new Error('fetch failed'), '/api/widgets/generate'))
      .toEqual({ status: 500, message: 'fetch failed' })
  })

  it('maps an H3 credit-gate 402 (statusCode + data.balance) into an in-band frame', () => {
    // Widget generate opens the stream before reserving, so a 402 can no longer ride
    // as HTTP status — it has to become the same frame the client re-types from a
    // pre-stream 402. H3 createError uses statusCode/data, not the SDK's status.
    const err = Object.assign(new Error('insufficient_credits'), {
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', balance: 42 }
    })
    expect(aiErrorFrame(err, '/api/widgets/generate')).toEqual({
      status: 402,
      code: 'insufficient_credits',
      balance: 42
    })
  })

  it('maps an H3 auth 401 to auth_required, not operator-key-unavailable', () => {
    const err = Object.assign(new Error('Sign in to use platform AI'), {
      statusCode: 401,
      statusMessage: 'Sign in to use platform AI'
    })
    expect(aiErrorFrame(err, '/api/widgets/generate')).toEqual({
      status: 401,
      code: 'auth_required'
    })
  })

  it('agrees with upstreamAiError on every case it maps', () => {
    for (const err of [
      apiError(400, 'Your credit balance is too low'),
      apiError(401, 'invalid x-api-key'),
      apiError(429, 'rate_limit_error'),
      apiError(529, 'overloaded_error')
    ]) {
      const frame = aiErrorFrame(err, '/api/copilot/stream')
      const mapped = h3(upstreamAiError(err, '/api/copilot/stream'))
      expect(mapped.statusCode).toBe(frame.status)
      expect(mapped.statusMessage).toBe(frame.code)
    }
  })
})
