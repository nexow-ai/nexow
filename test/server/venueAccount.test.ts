// @vitest-environment node
//
// Cloud orders on every venue: anything but OANDA runs the venue's OWN browser adapter
// with the decrypted connection mapped exactly as the browser maps it (toRuntimeConn),
// market-only. A venue whose trading needs the user's machine is refused by name.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const placed = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('~/connections', () => ({
  PROVIDERS: {
    binance: {
      placeOrder: vi.fn(async (...args: unknown[]) => {
        placed.calls.push(args)
        return { provider: 'binance', status: 'filled', orderId: 'o-1', instrument: 'BTCUSDT', units: -0.1, price: 64000 }
      }),
      closePosition: vi.fn(async () => ({ provider: 'binance', status: 'pending', instrument: 'BTCUSDT', units: 0 }))
    },
    interactive_brokers: { placeOrder: vi.fn() },
    // What an adapter's relative proxy $fetch throws with no request to resolve against.
    kraken: { placeOrder: vi.fn(async () => { throw new TypeError('Failed to parse URL from /api/connections/kraken') }) },
    keyless: {}
  }
}))

const { placeCloudOrder, closeCloudPosition } = await import('~~/server/utils/venueAccount')

const conn = (providerId: string) => ({ providerId, environment: 'demo', accountId: 'spot', credentials: { apiKey: 'k', secret: 's' } })

beforeEach(() => { placed.calls = [] })

describe('placeCloudOrder on a non-OANDA venue', () => {
  it('runs the adapter, market-only, with the browser-shaped connection', async () => {
    const r = await placeCloudOrder(conn('binance'), { symbol: 'BTCUSDT', units: -0.1 })
    expect(placed.calls[0]).toEqual([
      { provider: 'binance', symbol: 'BTCUSDT', units: -0.1, type: 'market' },
      { providerId: 'binance', apiKey: 'k', meta: { secret: 's', environment: 'practice', accountId: 'spot' } }
    ])
    expect(r).toEqual({ status: 'filled', instrument: 'BTCUSDT', units: -0.1, price: 64000, orderId: 'o-1' })
  })

  it('closes through the adapter too', async () => {
    expect(await closeCloudPosition(conn('binance'), { symbol: 'BTCUSDT', side: 'long' })).toMatchObject({ status: 'pending', instrument: 'BTCUSDT' })
  })

  it('outside a request (a scheduled run) says where cloud trading works instead of a URL error', async () => {
    await expect(placeCloudOrder(conn('kraken'), { symbol: 'XBTUSD', units: 1 })).rejects.toThrow(/works from a widget's agents/)
  })

  it('refuses Interactive Brokers by name, and a venue with no order method', async () => {
    await expect(placeCloudOrder(conn('interactive_brokers'), { symbol: 'AAPL', units: 1 })).rejects.toThrow(/own machine/)
    await expect(placeCloudOrder(conn('keyless'), { symbol: 'X', units: 1 })).rejects.toThrow(/isn't supported for 'keyless'/)
  })
})
