// @vitest-environment node
//
// Pure-logic tests for the browser-safe mappers of the prop-firm platform
// connectors (TopstepX, MetaApi, cTrader, TradeLocker, Match-Trader, DXtrade).
// Every sample below mirrors a response documented in the platform's official
// API reference (see the header comment of each adapter): the point is that
// signs, units and the balance/equity split come out right, since those are the
// numbers a prop trader watches against the firm's limits.

import { describe, it, expect } from 'vitest'
import { mapTopstepxAccount, mapTopstepxPosition } from '~/connections/providers/topstepx'
import {
  mapMetaapiAccount,
  mapMetaapiPosition,
  metaapiAccountKey,
  parseMetaapiAccountKey
} from '~/connections/providers/metaapi'
import {
  ctraderAccountKey,
  ctraderAuthorizeUrl,
  ctraderScale,
  mapCtraderAccount,
  mapCtraderPositions,
  parseCtraderAccountKey
} from '~/connections/providers/ctrader'
import { mapTradelockerAccount, mapTradelockerPosition } from '~/connections/providers/tradelocker'
import { mapMatchTraderAccount, mapMatchTraderPosition } from '~/connections/providers/match-trader'
import { mapDxtradeAccount, mapDxtradePosition } from '~/connections/providers/dxtrade'
import { PROVIDERS } from '~/connections'

describe('registry', () => {
  it('registers every prop-firm platform as a read-only account venue', () => {
    for (const id of ['topstepx', 'metaapi', 'ctrader', 'tradelocker', 'match_trader', 'dxtrade']) {
      const p = PROVIDERS[id]
      expect(p, id).toBeDefined()
      expect(p!.fetchAccount, id).toBeTypeOf('function')
      expect(p!.fetchPositions, id).toBeTypeOf('function')
      expect(p!.validate, id).toBeTypeOf('function')
      // Read-only by design: no order surface on prop accounts.
      expect(p!.placeOrder, id).toBeUndefined()
      expect(p!.closePosition, id).toBeUndefined()
    }
  })

  it('refuses candles with a clear message instead of faking a chart', async () => {
    await expect(PROVIDERS.topstepx!.fetchHistory({ symbol: 'ES', interval: '1m' } as never, null)).rejects.toThrow(
      /account monitoring only/
    )
    let msg = ''
    PROVIDERS.metaapi!.subscribe({ symbol: 'EURUSD' } as never, null, () => {}, (m) => (msg = m))
    expect(msg).toMatch(/account monitoring only/)
  })
})

describe('TopstepX', () => {
  it('signs position size by PositionType (1 long, 2 short)', () => {
    expect(mapTopstepxPosition({ contractId: 'CON.F.US.EP.Z26', type: 1, size: 2, averagePrice: 6012.5 })).toMatchObject({
      symbol: 'CON.F.US.EP.Z26',
      units: 2,
      side: 'long',
      averagePrice: 6012.5
    })
    expect(mapTopstepxPosition({ contractDisplayName: 'MNQZ6', type: 2, size: 3 })).toMatchObject({
      symbol: 'MNQZ6',
      units: -3,
      side: 'short'
    })
    expect(mapTopstepxPosition({ type: 0, size: 1 }).side).toBe('flat')
  })

  it('reports the balance without inventing open P/L', () => {
    const a = mapTopstepxAccount({ id: 465, name: '50KTC-V2-1', balance: 50250.5 }, 2)
    expect(a).toMatchObject({ accountId: '465', balance: 50250.5, nav: 50250.5, unrealizedPL: 0, openPositionCount: 2 })
  })
})

describe('MetaApi', () => {
  it('round-trips the region|id account key and rejects a broken one', () => {
    const key = metaapiAccountKey({ _id: '865d3a4d-3803-486d-bdf3-a85679d9fad2', region: 'new-york' })
    expect(key).toBe('new-york|865d3a4d-3803-486d-bdf3-a85679d9fad2')
    expect(parseMetaapiAccountKey(key)).toEqual({ region: 'new-york', accountId: '865d3a4d-3803-486d-bdf3-a85679d9fad2' })
    expect(() => parseMetaapiAccountKey('only-an-id')).toThrow(/reconnect/)
  })

  it('maps account-information (documented sample) with equity as NAV', () => {
    const a = mapMetaapiAccount(
      'x',
      { currency: 'USD', balance: 7319.9, equity: 7306.649913200001, margin: 184.1, freeMargin: 7120.22 },
      1
    )
    expect(a.balance).toBe(7319.9)
    expect(a.nav).toBeCloseTo(7306.6499, 4)
    expect(a.unrealizedPL).toBeCloseTo(-13.2501, 4)
    expect(a.marginUsed).toBe(184.1)
    expect(a.marginAvailable).toBe(7120.22)
  })

  it('maps positions in signed lots', () => {
    const p = mapMetaapiPosition({
      symbol: 'AUDNZD',
      type: 'POSITION_TYPE_SELL',
      volume: 0.1,
      openPrice: 1.05782,
      profit: -28.47,
      unrealizedProfit: -28.4715
    })
    expect(p).toMatchObject({ symbol: 'AUDNZD', units: -0.1, side: 'short', averagePrice: 1.05782, unrealizedPL: -28.4715 })
    expect(mapMetaapiPosition({ type: 'POSITION_TYPE_BUY', volume: 2 }).units).toBe(2)
  })
})

describe('cTrader', () => {
  it('scales int64 money by moneyDigits', () => {
    expect(ctraderScale(10053099944, 8)).toBeCloseTo(100.53099944, 8)
    expect(ctraderScale(1234567, 2)).toBe(12345.67)
    expect(ctraderScale(500, undefined)).toBe(5) // defaults to cents
  })

  it('keeps live/demo in the account key', () => {
    expect(ctraderAccountKey(123456, true)).toBe('123456|1')
    expect(parseCtraderAccountKey('123456|0')).toEqual({ accountId: 123456, isLive: false })
    expect(() => parseCtraderAccountKey('abc|1')).toThrow(/reconnect/)
  })

  it('asks only for the read-only accounts scope', () => {
    const url = new URL(ctraderAuthorizeUrl('cid_1', 'https://x.nexow.ai/oauth/ctrader'))
    expect(url.origin + url.pathname).toBe('https://id.ctrader.com/my/settings/openapi/grantingaccess/')
    expect(url.searchParams.get('scope')).toBe('accounts')
    expect(url.searchParams.get('redirect_uri')).toBe('https://x.nexow.ai/oauth/ctrader')
  })

  it('builds equity from balance + net unrealized P/L and positions from cents', () => {
    const snap = {
      trader: { balance: 10_000_000, moneyDigits: 2 }, // 100,000.00
      currency: 'USD',
      positions: [
        { positionId: 7, price: 1.1, usedMargin: 33333, moneyDigits: 2, tradeData: { symbolId: 1, volume: 100000, tradeSide: 2 } }
      ],
      pnl: [{ positionId: 7, netUnrealizedPnL: -2550, grossUnrealizedPnL: -2500 }],
      pnlMoneyDigits: 2,
      symbols: { '1': 'EURUSD' }
    }
    expect(mapCtraderAccount('9', snap)).toMatchObject({
      balance: 100000,
      unrealizedPL: -25.5,
      nav: 99974.5,
      marginUsed: 333.33,
      currency: 'USD'
    })
    expect(mapCtraderPositions(snap)[0]).toMatchObject({
      symbol: 'EURUSD',
      units: -1000,
      side: 'short',
      averagePrice: 1.1,
      unrealizedPL: -25.5
    })
  })
})

describe('TradeLocker', () => {
  it('reads equity from projectedBalance and open P/L from openNetPnL', () => {
    const a = mapTradelockerAccount({
      account: { id: '123', currency: 'USD' },
      state: { balance: 10000, projectedBalance: 9950, openNetPnL: -50, todayNet: -20, availableFunds: 9800, positionsCount: 1 },
      positions: []
    })
    expect(a).toMatchObject({ balance: 10000, nav: 9950, unrealizedPL: -50, realizedPL: -20, marginAvailable: 9800, openPositionCount: 1 })
  })

  it('signs positions by side', () => {
    expect(
      mapTradelockerPosition({ symbol: 'XAUUSD', side: 'sell', qty: '0.5', avgPrice: '2400.1', unrealizedPl: '-12.3' })
    ).toMatchObject({ symbol: 'XAUUSD', units: -0.5, side: 'short', averagePrice: 2400.1, unrealizedPL: -12.3 })
  })
})

describe('Match-Trader', () => {
  it('parses the string-valued /balance response (documented sample)', () => {
    const a = mapMatchTraderAccount('A1', {
      balance: { balance: '1010.00', equity: '1005.50', margin: '20.00', freeMargin: '985.50', profit: '-4.30', netProfit: '-4.50', currency: 'EUR' },
      positions: [{}]
    })
    expect(a).toMatchObject({ balance: 1010, nav: 1005.5, unrealizedPL: -4.5, marginUsed: 20, marginAvailable: 985.5, currency: 'EUR', openPositionCount: 1 })
  })

  it('maps open positions (documented sample)', () => {
    expect(
      mapMatchTraderPosition({ id: 'W6910422326264457', symbol: 'EURUSD', alias: 'EURUSD', volume: 0.01, side: 'SELL', openPrice: 1.10866, profit: -0.06 })
    ).toMatchObject({ symbol: 'EURUSD', units: -0.01, side: 'short', averagePrice: 1.10866, unrealizedPL: -0.06 })
  })
})

describe('DXtrade', () => {
  it('maps account metrics with its base currency', () => {
    const a = mapDxtradeAccount('ACC1', { balance: 100000, equity: 100250, openPl: 250, dayClosedPl: 75, initialMargin: 1000, availableFunds: 99250, openPositionsCount: 1 }, 'USD')
    expect(a).toMatchObject({ balance: 100000, nav: 100250, unrealizedPL: 250, realizedPL: 75, marginUsed: 1000, marginAvailable: 99250, openPositionCount: 1 })
  })

  it('keeps the signed quantity of position metrics', () => {
    expect(mapDxtradePosition({ symbol: 'EUR/USD', quantity: -100000, avgOpenPrice: 1.1, openPl: 12 })).toMatchObject({
      units: -100000,
      side: 'short',
      unrealizedPL: 12
    })
  })
})
