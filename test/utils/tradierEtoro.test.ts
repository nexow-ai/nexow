// @vitest-environment node
//
// Read-only brokers on the services proxy: Tradier and eToro. Response mappers
// (shapes from each API's documented examples), the proxy allow-list that
// keeps order endpoints out, and catalog/registry wiring.

import { describe, it, expect } from 'vitest'
import {
  mapTradierAccount,
  mapTradierAccounts,
  mapTradierPosition,
  tradierList
} from '~/connections/providers/tradier'
import { etoroEnvironment, mapEtoroAccount, mapEtoroPosition } from '~/connections/providers/etoro'
import { SERVICE_REST, credentialRefusal, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

describe('Tradier mappers', () => {
  it('normalizes object | array | "null"', () => {
    expect(tradierList({ a: 1 })).toEqual([{ a: 1 }])
    expect(tradierList([{ a: 1 }, { a: 2 }])).toHaveLength(2)
    expect(tradierList('null')).toEqual([])
    expect(tradierList(undefined)).toEqual([])
  })

  it('lists open accounts from the profile, one or many', () => {
    expect(mapTradierAccounts({ profile: { account: { account_number: 'VA1', type: 'margin', status: 'active' } } })).toEqual([
      { id: 'VA1', label: 'VA1 · margin', currency: 'USD' }
    ])
    const many = mapTradierAccounts({
      profile: {
        account: [
          { account_number: 'A', type: 'cash', classification: 'individual' },
          { account_number: 'B', status: 'closed' },
          { type: 'margin' }
        ]
      }
    })
    expect(many.map((a) => a.id)).toEqual(['A'])
  })

  it('maps balances: equity, cash, P/L and buying power by account type', () => {
    const margin = mapTradierAccount(
      'VA1',
      { balances: { total_equity: 17798.36, total_cash: 1000, open_pl: -12.5, close_pl: 40, margin: { stock_buying_power: 6363.86 } } },
      3
    )
    expect(margin).toMatchObject({
      provider: 'tradier',
      accountId: 'VA1',
      balance: 1000,
      nav: 17798.36,
      unrealizedPL: -12.5,
      realizedPL: 40,
      marginAvailable: 6363.86,
      openPositionCount: 3
    })
    expect(mapTradierAccount('C', { balances: { total_cash: 500, cash: { cash_available: 450 } } }, 0).marginAvailable).toBe(450)
  })

  it('values positions at the latest quote, shorts and options included', () => {
    const long = mapTradierPosition({ symbol: 'AAPL', quantity: 10, cost_basis: 1500 }, { symbol: 'AAPL', last: 180 })
    expect(long).toMatchObject({ units: 10, side: 'long', averagePrice: 150, unrealizedPL: 300, marginUsed: 1800 })

    const short = mapTradierPosition({ symbol: 'TSLA', quantity: -5, cost_basis: -1000 }, { symbol: 'TSLA', last: 190 })
    expect(short).toMatchObject({ side: 'short', averagePrice: 200, unrealizedPL: 50, marginUsed: 950 })

    const option = mapTradierPosition(
      { symbol: 'SPY260116C00600000', quantity: 2, cost_basis: 1000 },
      { symbol: 'SPY260116C00600000', last: 7, type: 'option', contract_size: 100 }
    )
    expect(option).toMatchObject({ averagePrice: 5, unrealizedPL: 400, marginUsed: 1400 })

    // No quote: valued at cost, P/L 0.
    expect(mapTradierPosition({ symbol: 'X', quantity: 1, cost_basis: 10 }, undefined)).toMatchObject({ unrealizedPL: 0, marginUsed: 10 })
  })
})

describe('eToro mappers', () => {
  const snapshot = {
    cid: 4498,
    accountCurrency: 'USD',
    accountTotals: {
      accountAvailableCash: 4320.84,
      accountCurrentPnl: -300.35,
      accountTotalValue: 5154.48,
      accountTotalUsedMargin: 1133.99,
      accountBalance: 4320.84
    },
    instrumentAggregates: [
      { instrumentId: 100000, netUnits: 0.008076, netAvgOpenRate: 105233.5, accountCurrencyReturn: -225.3, totalMarginAccountCurrency: 849.86 }
    ]
  }

  it('picks real unless demo is chosen', () => {
    expect(etoroEnvironment({ environment: 'demo' })).toBe('demo')
    expect(etoroEnvironment({})).toBe('real')
    expect(etoroEnvironment(null)).toBe('real')
  })

  it('maps the snapshot totals to the account summary', () => {
    expect(mapEtoroAccount(snapshot, '4498')).toEqual({
      provider: 'etoro',
      accountId: '4498',
      currency: 'USD',
      balance: 4320.84,
      nav: 5154.48,
      unrealizedPL: -300.35,
      realizedPL: 0,
      marginUsed: 1133.99,
      marginAvailable: 4320.84,
      openPositionCount: 1,
      openTradeCount: 1
    })
  })

  it('names held assets by instrument id, falling back to #id', () => {
    const row = snapshot.instrumentAggregates[0]!
    expect(mapEtoroPosition(row, new Map([[100000, 'BTC']]))).toMatchObject({
      symbol: 'BTC',
      units: 0.008076,
      side: 'long',
      averagePrice: 105233.5,
      unrealizedPL: -225.3,
      marginUsed: 849.86
    })
    expect(mapEtoroPosition(row, new Map()).symbol).toBe('#100000')
  })
})

describe('proxy allow-list', () => {
  it('keeps Tradier to profile, account reads and market data on live or sandbox', () => {
    const s = SERVICE_REST.tradier!
    expect(resolveServiceRequest(s, { apiKey: 't', path: '/v1/accounts/VA1/balances' }).url).toBe('https://api.tradier.com/v1/accounts/VA1/balances')
    expect(resolveServiceRequest(s, { apiKey: 't', region: 'sandbox', path: '/v1/markets/quotes', params: { symbols: 'AAPL' } }).url).toBe(
      'https://sandbox.tradier.com/v1/markets/quotes?symbols=AAPL'
    )
    expect(resolveServiceRequest(s, { apiKey: 't', path: '/v1/user/profile' }).headers.Authorization).toBe('Bearer t')
    // Order placement is a POST: never allowed, and other roots are refused.
    expect(() => resolveServiceRequest(s, { apiKey: 't', path: '/v1/accounts/VA1/orders', params: { body: '{}' } })).toThrow(/takes no body/)
    expect(() => resolveServiceRequest(s, { apiKey: 't', path: '/v1/watchlists' })).toThrow(/allow-list/)
    expect(() => resolveServiceRequest(s, { apiKey: 't', path: '/v1/user/profile', region: 'prod' })).toThrow(/Unknown Tradier region/)
  })

  it('sends eToro both keys and a fresh request id, on read paths only', () => {
    const s = SERVICE_REST.etoro!
    const a = resolveServiceRequest(s, { apiKey: 'pub', secret: 'usr', path: '/api/v1/trading/info/real/aggregate-portfolio' })
    const b = resolveServiceRequest(s, { apiKey: 'pub', secret: 'usr', path: '/api/v1/market-data/instruments' })
    expect(a.url).toBe('https://public-api.etoro.com/api/v1/trading/info/real/aggregate-portfolio')
    expect(a.headers).toMatchObject({ 'x-api-key': 'pub', 'x-user-key': 'usr' })
    expect(a.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/)
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id'])
    expect(() => resolveServiceRequest(s, { apiKey: 'pub', path: '/api/v1/market-data/instruments' })).toThrow(/Missing eToro secret key/)
    expect(() => resolveServiceRequest(s, { apiKey: 'p', secret: 'u', path: '/api/v1/trading/execution/market-open-orders/by-amount' })).toThrow(
      /allow-list/
    )
  })
})

describe('refusal messages', () => {
  it('carries Tradier and eToro error fields', () => {
    expect(credentialRefusal('Tradier', 401, { fault: { faultstring: 'Invalid Access Token' } })).toBe(
      'Tradier rejected the credentials (401) — Invalid Access Token'
    )
    expect(credentialRefusal('eToro', 401, { errorCode: 'Unauthorized', errorMessage: 'Unauthorized' })).toMatch(/— Unauthorized$/)
  })
})

describe('catalog and registry', () => {
  it('registers both as read-only account venues with docs and the right fields', () => {
    for (const [id, keys] of [
      ['tradier', ['region', 'apiKey']],
      ['etoro', ['environment', 'apiKey', 'secret']]
    ] as const) {
      const p = PROVIDERS[id]
      expect(p?.id, id).toBe(id)
      expect(typeof p?.fetchAccount, id).toBe('function')
      expect(typeof p?.fetchPositions, id).toBe('function')
      expect(typeof p?.restGet, id).toBe('function')
      const v = getVenue(id)
      expect(v?.status, id).toBe('available')
      expect(v?.trading, id).toBe(false)
      expect(v?.docs?.length, id).toBe(1)
      expect((v?.auth?.fields ?? []).map((f) => f.key), id).toEqual(keys)
    }
    const tradierRegions = getVenue('tradier')?.auth?.fields?.[0]?.options?.map((o) => o.value)
    expect(tradierRegions).toEqual(Object.keys(SERVICE_REST.tradier!.regions!))
  })
})
