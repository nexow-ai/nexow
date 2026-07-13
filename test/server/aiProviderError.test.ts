// @vitest-environment node
// An operator-side outage must never reach the user as a billing message about THEIR
// credits — that's what made an exhausted operator key read as "your credit balance is
// too low" in the Copilot. These lock the mapping in.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { upstreamAiError } from '~/../server/utils/aiProviderError'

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
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/OUT OF FUNDS/))
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/NUXT_ANTHROPIC_API_KEY/))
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
