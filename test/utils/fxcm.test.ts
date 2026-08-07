// @vitest-environment node
//
// Tests the FXCM provider adapter's venue-specific logic by stubbing the global
// `$fetch` it uses to reach the Nitro proxy, and asserting the proxy bodies it
// builds plus the normalized results it returns. The two FXCM quirks under test:
//   - candles are addressed by an integer offer_id resolved from the Offers table,
//     and charted at the bid/ask MID price;
//   - the contract's signed `units` map to/from FXCM lots of 1K (amountK).

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'

const fetchMock = vi.fn()

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).$fetch = fetchMock
})

beforeEach(() => {
  fetchMock.mockReset()
})

// Route a proxy call on the FXCM path the adapter sends in the request body.
function routeProxy(handlers: Record<string, unknown>) {
  fetchMock.mockImplementation((_url: string, opts: { body: { path: string; params?: Record<string, unknown> } }) => {
    const { path } = opts.body
    if (path.startsWith('/candles/')) return Promise.resolve(handlers.candles)
    if (path === '/trading/get_model') {
      const models = (opts.body.params?.models as string[] | string) ?? ''
      const wantsAccount = Array.isArray(models) ? models.includes('Account') : models === 'Account'
      if (wantsAccount && handlers.account) return Promise.resolve(handlers.account)
      if (Array.isArray(models) && models.includes('OpenPosition') && handlers.positions && !wantsAccount) {
        return Promise.resolve(handlers.positions)
      }
      if (models === 'OpenPosition' && handlers.positions) return Promise.resolve(handlers.positions)
      return Promise.resolve(handlers.offers)
    }
    return Promise.resolve(handlers.write)
  })
}

const conn = { providerId: 'fxcm', apiKey: 'tok', meta: { environment: 'practice', accountId: '1027808' } }

describe('fxcm provider', () => {
  it('resolves the offer_id then maps candles at the bid/ask mid price', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      offers: { response: { executed: true }, offers: [{ offerId: 7, currency: 'EUR/USD' }] },
      // [time, bidOpen, bidClose, bidHigh, bidLow, askOpen, askClose, askHigh, askLow, tickQty]
      candles: { response: { executed: true }, candles: [[1700000000, 1.1, 1.12, 1.13, 1.09, 1.11, 1.13, 1.14, 1.1, 500]] }
    })

    const candles = await fxcm.fetchHistory({ symbol: 'EUR/USD', interval: '1h', limit: 300 }, conn)
    expect(candles).toHaveLength(1)
    const c = candles[0]!
    expect(c.time).toBe(1700000000)
    expect(c.volume).toBe(500)
    expect(c.open).toBeCloseTo(1.105, 6)
    expect(c.high).toBeCloseTo(1.135, 6)
    expect(c.low).toBeCloseTo(1.095, 6)
    expect(c.close).toBeCloseTo(1.125, 6)

    // The candle read targets /candles/{offerId}/{period}; the period is the
    // FXCM mapping of '1h' (H1) and num is the clamped limit.
    const candleCall = fetchMock.mock.calls.find((c) => c[1].body.path.startsWith('/candles/'))!
    expect(candleCall[1].body.path).toBe('/candles/7/H1')
    expect(candleCall[1].body.params).toEqual({ num: 300 })
  })

  it('discovers accounts on validate', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      account: { response: { executed: true }, accounts: [{ accountId: '1027808', accountName: '01027808' }] }
    })
    const res = await fxcm.validate!({ apiKey: 'tok', meta: { environment: 'demo' } })
    expect(res.environment).toBe('practice')
    expect(res.accounts).toEqual([{ id: '1027808', label: '01027808' }])
  })

  it('maps an open position to signed units (amountK x 1000, negative for sells)', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      positions: {
        response: { executed: true },
        open_positions: [
          { tradeId: '1', currency: 'EUR/USD', isBuy: false, amountK: 2, open: 1.2, grossPL: -3.5, usedMargin: 52 }
        ]
      }
    })
    const positions = await fxcm.fetchPositions!(conn)
    expect(positions).toEqual([
      {
        provider: 'fxcm',
        symbol: 'EUR/USD',
        units: -2000,
        side: 'short',
        averagePrice: 1.2,
        unrealizedPL: -3.5,
        realizedPL: 0,
        marginUsed: 52
      }
    ])
  })

  it('converts units to FXCM lots (K) when placing a market order', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({ write: { response: { executed: true }, data: { orderId: 42 } } })

    const result = await fxcm.placeOrder!({ symbol: 'EUR/USD', units: 10000, type: 'market' }, conn)

    const writeCall = fetchMock.mock.calls.find((c) => c[1].body.path === '/trading/open_trade')!
    expect(writeCall[1].body.params).toMatchObject({
      account_id: '1027808',
      symbol: 'EUR/USD',
      is_buy: 'true',
      amount: 10,
      order_type: 'AtMarket'
    })
    expect(result).toMatchObject({
      provider: 'fxcm',
      // Ack only — FXCM returns an orderId with no executed size or price, so
      // claiming 'filled' would make a venue-rejected order look successful.
      status: 'pending',
      orderId: '42',
      instrument: 'EUR/USD',
      units: 10000
    })
  })

  it('places a sell limit order via create_entry_order with the rate', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({ write: { response: { executed: true }, data: { orderId: 99 } } })

    const result = await fxcm.placeOrder!({ symbol: 'GBP/JPY', units: -5000, type: 'limit', price: 190.5 }, conn)

    const writeCall = fetchMock.mock.calls.find((c) => c[1].body.path === '/trading/create_entry_order')!
    expect(writeCall[1].body.params).toMatchObject({
      symbol: 'GBP/JPY',
      is_buy: 'false',
      amount: 5,
      order_type: 'Entry',
      rate: 190.5,
      time_in_force: 'GTC'
    })
    expect(result.status).toBe('pending')
    expect(result.units).toBe(-5000)
  })

  it('rejects zero-unit and price-less limit orders before calling the proxy', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({})
    await expect(fxcm.placeOrder!({ symbol: 'EUR/USD', units: 0 }, conn)).rejects.toThrow(/non-zero/)
    await expect(fxcm.placeOrder!({ symbol: 'EUR/USD', units: 1000, type: 'limit' }, conn)).rejects.toThrow(/price/)
  })

  it('surfaces a rejected FXCM response (executed:false)', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({ positions: { response: { executed: false, error: 'Session expired' } } })
    await expect(fxcm.fetchPositions!(conn)).rejects.toThrow('Session expired')
  })

  // close_all_for_symbol flattens BOTH legs, so honouring `side` has to go
  // per-trade — otherwise closing the long on a hedged book silently closed the
  // short too, an unrequested trade.
  it('closes only the requested side, per-trade, leaving the other leg open', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      positions: {
        response: { executed: true },
        open_positions: [
          { tradeId: 'T1', currency: 'EUR/USD', isBuy: true, amountK: 10, open: 1.1 },
          { tradeId: 'T2', currency: 'EUR/USD', isBuy: false, amountK: 4, open: 1.2 }
        ]
      },
      write: { response: { executed: true } }
    })

    const res = await fxcm.closePosition!({ symbol: 'EUR/USD', side: 'long' }, conn)

    const closeAll = fetchMock.mock.calls.find((c) => c[1].body.path === '/trading/close_all_for_symbol')
    expect(closeAll, 'a sided close must NOT use close_all_for_symbol').toBeUndefined()
    const perTrade = fetchMock.mock.calls.filter((c) => c[1].body.path === '/trading/close_trade')
    expect(perTrade).toHaveLength(1)
    expect(perTrade[0]![1].body.params).toMatchObject({ trade_id: 'T1', amount: 10 })
    expect(res).toMatchObject({ provider: 'fxcm', status: 'pending', instrument: 'EUR/USD', units: 10000 })
  })

  it('closes the whole symbol with close_all_for_symbol when no side is given', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      positions: {
        response: { executed: true },
        open_positions: [{ tradeId: 'T1', currency: 'EUR/USD', isBuy: true, amountK: 10, open: 1.1 }]
      },
      write: { response: { executed: true } }
    })

    await fxcm.closePosition!({ symbol: 'EUR/USD' }, conn)
    expect(fetchMock.mock.calls.some((c) => c[1].body.path === '/trading/close_all_for_symbol')).toBe(true)
    expect(fetchMock.mock.calls.some((c) => c[1].body.path === '/trading/close_trade')).toBe(false)
  })

  it('reports unknown rather than trading when the requested side is not open', async () => {
    const { fxcm } = await import('~/connections/providers/fxcm')
    routeProxy({
      positions: {
        response: { executed: true },
        open_positions: [{ tradeId: 'T1', currency: 'EUR/USD', isBuy: true, amountK: 10, open: 1.1 }]
      },
      write: { response: { executed: true } }
    })

    const res = await fxcm.closePosition!({ symbol: 'EUR/USD', side: 'short' }, conn)
    expect(res).toMatchObject({ status: 'unknown', units: 0 })
    expect(fetchMock.mock.calls.some((c) => c[1].body.path.startsWith('/trading/close'))).toBe(false)
  })

})
