// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { defaultProviderFor } from '~/utils/providers'

describe('defaultProviderFor', () => {
  it('routes underscored instruments to OANDA', () => {
    expect(defaultProviderFor('EUR_USD')).toBe('oanda')
    expect(defaultProviderFor('GBP_JPY')).toBe('oanda')
    expect(defaultProviderFor('BTC_USD')).toBe('oanda')
  })

  it('routes non-underscored symbols to binance', () => {
    expect(defaultProviderFor('BTCUSDT')).toBe('binance')
    expect(defaultProviderFor('ETHUSDT')).toBe('binance')
  })

  it('falls back to binance for empty/missing input', () => {
    expect(defaultProviderFor('')).toBe('binance')
    // @ts-expect-error — exercising the `symbol || ''` guard against nullish input
    expect(defaultProviderFor(undefined)).toBe('binance')
  })
})
