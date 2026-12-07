// @vitest-environment node
//
// Which upstream failures a durable build may retry. Seen in production: every build failing
// with OpenRouter's 402 for Nexow's own AI account (not the user's credits) sat on "retrying"
// for up to three slices — a quarter of an hour — before the user heard anything, and the
// failed turn's card then blamed a closed page.
import { describe, it, expect } from 'vitest'
import { failureFlags, isTerminalUpstream, isTransientUpstream } from '~~/server/utils/widgetBuildJobs'
import { operatorFundsFailure } from '~/codegen/credits'

const raw = (message: string, extra = '') =>
  new Error(`402 {"type":"error","error":{"type":"billing_error","message":"${message}","error_type":"payment_required"}${extra}}`)

const EMPTY = raw("This request's maximum cost exceeds your available credits. Add credits, or lower max_tokens or prompt size.", ',"metadata":{"reason":"weight_exceeds_budget","limit_source":"openrouter_credits"}')
const IN_FLIGHT = raw('This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.', ',"metadata":{"limit_source":"openrouter_in_flight_budget"}')

describe('operator AI account out of funds', () => {
  it('tells an empty account from one whose balance is reserved by running requests', () => {
    expect(operatorFundsFailure(EMPTY.message)).toBe('empty')
    expect(operatorFundsFailure(IN_FLIGHT.message)).toBe('in-flight')
    expect(operatorFundsFailure('insufficient_credits')).toBeNull()
    expect(operatorFundsFailure('529 overloaded')).toBeNull()
  })

  it('fails an empty account at once, and leaves the in-flight one to the retry budget', () => {
    expect(isTerminalUpstream(EMPTY)).toBe(true)
    expect(isTerminalUpstream(IN_FLIGHT)).toBe(false)
    expect(isTerminalUpstream(new Error('529 overloaded'))).toBe(false)
    // Nor is it "transient" for the route's own retry: a 402 never was.
    expect(isTransientUpstream(Object.assign(EMPTY, { status: 402 }))).toBe(false)
  })

  it('records the failed turn as the provider card, never as a credits or raw-JSON card', () => {
    expect(failureFlags(EMPTY.message)).toEqual({ aiUnavailable: true })
    expect(failureFlags(IN_FLIGHT.message)).toEqual({ aiUnavailable: true })
    // The user's OWN credits stay their own card.
    expect(failureFlags('insufficient_credits')).toEqual({ needCredits: true })
  })
})
