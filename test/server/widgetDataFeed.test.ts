// @vitest-environment node
//
// matchParams is THE gate on a profile data API. Everything a public caller can
// influence goes through it, and it runs BEFORE any credential is decrypted — so
// a hole here is a hole straight onto the author's broker connection. These lock
// the frozen-allow-list behaviour in.
import { describe, it, expect } from 'vitest'
import { matchParams, FeedError, notFound } from '~/../server/utils/widgetDataFeed'

const historyEndpoint = {
  method: 'history',
  param_enum: { symbol: ['EUR_USD', 'GBP_USD'], interval: ['H1'] }
}

/** matchParams throws; assert the refusal is the indistinguishable 404. */
function refuses(fn: () => unknown): boolean {
  try {
    fn()
    return false
  } catch (err) {
    return err instanceof FeedError && err.statusCode === 404
  }
}

describe('matchParams — the frozen allow-list', () => {
  it('accepts a published combination', () => {
    expect(matchParams(historyEndpoint, { symbol: 'EUR_USD', interval: 'H1' }))
      .toEqual({ symbol: 'EUR_USD', interval: 'H1' })
  })

  it('accepts every published value, not just the first', () => {
    expect(matchParams(historyEndpoint, { symbol: 'GBP_USD', interval: 'H1' }))
      .toEqual({ symbol: 'GBP_USD', interval: 'H1' })
  })

  it('refuses a value the author did not publish', () => {
    expect(refuses(() => matchParams(historyEndpoint, { symbol: 'USD_JPY', interval: 'H1' }))).toBe(true)
  })

  it('refuses a param the author did not publish at all', () => {
    expect(refuses(() => matchParams(
      { method: 'history', param_enum: { symbol: ['EUR_USD'] } },
      { symbol: 'EUR_USD', limit: '5000' }
    ))).toBe(true)
  })

  it('refuses a param the METHOD does not declare, even if enumerated', () => {
    // A malformed endpoint row must not widen the surface.
    expect(refuses(() => matchParams(
      { method: 'history', param_enum: { connectionId: ['conn-1'] } },
      { connectionId: 'conn-1' }
    ))).toBe(true)
  })

  it('refuses a partial call — a variant is a whole call', () => {
    expect(refuses(() => matchParams(historyEndpoint, { symbol: 'EUR_USD' }))).toBe(true)
  })

  it('refuses repeated query keys rather than picking one', () => {
    expect(refuses(() => matchParams(historyEndpoint, { symbol: ['EUR_USD', 'GBP_USD'], interval: 'H1' }))).toBe(true)
  })

  it('refuses a blocked method outright, whatever the row says', () => {
    // Defence in depth: the DB CHECK should make this unreachable.
    expect(refuses(() => matchParams(
      { method: 'positions', param_enum: {} },
      {}
    ))).toBe(true)
    expect(refuses(() => matchParams({ method: 'account', param_enum: {} }, {}))).toBe(true)
    expect(refuses(() => matchParams({ method: 'order', param_enum: {} }, {}))).toBe(true)
  })

  it('compares as strings, because a query string cannot preserve 5 vs "5"', () => {
    const ep = { method: 'history', param_enum: { symbol: ['EUR_USD'], limit: [500] } }
    expect(matchParams(ep, { symbol: 'EUR_USD', limit: '500' })).toEqual({ symbol: 'EUR_USD', limit: '500' })
  })

  it('accepts the no-param case only when nothing is published', () => {
    expect(matchParams({ method: 'collections', param_enum: {} }, {})).toEqual({})
  })

  it('ignores undefined/null query values rather than treating them as supplied', () => {
    expect(refuses(() => matchParams(historyEndpoint, { symbol: 'EUR_USD', interval: undefined }))).toBe(true)
  })

  it('refuses when the enum is not a list (a malformed row is not a wildcard)', () => {
    expect(refuses(() => matchParams(
      { method: 'history', param_enum: { symbol: '*' } as never },
      { symbol: 'anything' }
    ))).toBe(true)
  })
})

describe('refusals are indistinguishable', () => {
  it('notFound is a 404, never a 403 — the existence of a feed is itself information', () => {
    const e = notFound()
    expect(e.statusCode).toBe(404)
    expect(e.message).toBe('Not found')
  })
})
