// @vitest-environment node
//
// Pure-logic tests for the OKX helpers: host + HMAC signing
// (server/utils/okx.ts) and the browser-safe symbol/bar/candle/order mappers
// (app/connections/providers/okx.ts). No Nuxt environment needed — the `~`/`~~`
// aliases resolve via vitest.config.ts. Anything that needs the network / a key
// lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { OKX_BASE_URL, okxAuthMessage, okxSign, okxTimestamp } from '~~/server/utils/okx'
import {
  okxInstId,
  okxIsDerivative,
  okxBar,
  mapOkxCandles,
  okxOrderParams,
  mapOkxOrderResult,
  mapOkxPosition
} from '~/connections/providers/okx'

describe('okx server helpers', () => {
  it('uses one host for live and demo (demo is a header, not a host)', () => {
    expect(OKX_BASE_URL).toBe('https://www.okx.com')
  })

  it('formats the ISO millisecond timestamp OKX signs', () => {
    expect(okxTimestamp(1607418537715)).toBe('2020-12-08T09:08:57.715Z')
  })

  it('builds the auth message as timestamp + METHOD + requestPath + body', () => {
    expect(okxAuthMessage('2020-12-08T09:08:57.715Z', 'get', '/api/v5/account/balance?ccy=BTC')).toBe(
      '2020-12-08T09:08:57.715ZGET/api/v5/account/balance?ccy=BTC'
    )
    expect(okxAuthMessage('T', 'POST', '/api/v5/trade/order', '{"instId":"BTC-USDT"}')).toBe(
      'TPOST/api/v5/trade/order{"instId":"BTC-USDT"}'
    )
  })

  it('HMAC-SHA256 base64-signs the auth message', () => {
    expect(okxSign('2020-12-08T09:08:57.715ZGET/api/v5/account/balance?ccy=BTC', 'SECRET')).toBe(
      '0azuf2P3QM2qo2oMwIFsbuxHutBKLHoi8P51EqM6Pb4='
    )
  })
})

describe('okxInstId', () => {
  it('splits concatenated symbols on a known quote and dashes other separators', () => {
    expect(okxInstId('BTCUSDT')).toBe('BTC-USDT')
    expect(okxInstId('btc/usdt')).toBe('BTC-USDT')
    expect(okxInstId('eth_btc')).toBe('ETH-BTC')
  })

  it('passes dash-separated instruments through (incl. SWAP / dated futures)', () => {
    expect(okxInstId('BTC-USDT')).toBe('BTC-USDT')
    expect(okxInstId('btc-usdt-swap')).toBe('BTC-USDT-SWAP')
    expect(okxInstId('BTC-USD-240329')).toBe('BTC-USD-240329')
  })

  it('defaults empty input to BTC-USDT', () => {
    expect(okxInstId('')).toBe('BTC-USDT')
  })

  it('classifies derivatives by the third instrument segment', () => {
    expect(okxIsDerivative('BTC-USDT')).toBe(false)
    expect(okxIsDerivative('BTC-USDT-SWAP')).toBe(true)
    expect(okxIsDerivative('BTC-USD-240329')).toBe(true)
  })
})

describe('okxBar', () => {
  it('keeps minutes lowercase but uppercases hours/days (OKX is case-sensitive)', () => {
    expect(okxBar('1m')).toBe('1m')
    expect(okxBar('30m')).toBe('30m')
    expect(okxBar('1h')).toBe('1H')
    expect(okxBar('4h')).toBe('4H')
    expect(okxBar('1d')).toBe('1D')
  })

  it('falls back to 1H for unmapped intervals and missing input', () => {
    expect(okxBar('7h')).toBe('1H')
    expect(okxBar(undefined)).toBe('1H')
  })
})

describe('mapOkxCandles', () => {
  it('maps newest-first string rows to ascending candles (ts ms -> seconds)', () => {
    const candles = mapOkxCandles([
      ['1700000060000', '101', '103', '100', '102', '6', 'x', 'y', '1'],
      ['1700000000000', '100', '102', '99', '101', '5', 'x', 'y', '1']
    ])
    expect(candles).toHaveLength(2)
    expect(candles[0]).toEqual({ time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 5 })
    expect(candles[1]!.time).toBe(1_700_000_060)
  })

  it('drops rows with a non-finite value and tolerates undefined', () => {
    expect(mapOkxCandles([['1700000000000', 'not-a-number', '1', '1', '1', '0']])).toEqual([])
    expect(mapOkxCandles(undefined)).toEqual([])
  })
})

describe('okxOrderParams', () => {
  it('builds a spot market order sized in the BASE currency (tgtCcy)', () => {
    expect(okxOrderParams({ symbol: 'btcusdt', units: 0.5 })).toEqual({
      instId: 'BTC-USDT',
      tdMode: 'cash',
      side: 'buy',
      ordType: 'market',
      sz: '0.5',
      tgtCcy: 'base_ccy'
    })
  })

  it('uses cross margin (and no tgtCcy) for derivatives', () => {
    expect(okxOrderParams({ symbol: 'BTC-USDT-SWAP', units: -2 })).toEqual({
      instId: 'BTC-USDT-SWAP',
      tdMode: 'cross',
      side: 'sell',
      ordType: 'market',
      sz: '2'
    })
  })

  it('builds a limit order with px and no tgtCcy', () => {
    expect(okxOrderParams({ symbol: 'ETH-USDT', units: 1, type: 'limit', price: 3000 })).toEqual({
      instId: 'ETH-USDT',
      tdMode: 'cash',
      side: 'buy',
      ordType: 'limit',
      sz: '1',
      px: '3000'
    })
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => okxOrderParams({ symbol: 'BTC-USDT', units: 0 })).toThrow(/non-zero/)
    expect(() => okxOrderParams({ symbol: 'BTC-USDT', units: 1, type: 'limit' })).toThrow(/price/)
  })
})

describe('mapOkxOrderResult', () => {
  it('maps a successful ack to pending with the order id', () => {
    expect(mapOkxOrderResult({ ordId: '123', sCode: '0' }, { symbol: 'btcusdt', units: 0.5 })).toEqual({
      provider: 'okx',
      status: 'pending',
      orderId: '123',
      instrument: 'BTC-USDT',
      units: 0.5,
      reason: undefined
    })
  })

  it('maps a per-order failure code to rejected with its message', () => {
    const r = mapOkxOrderResult({ sCode: '51008', sMsg: 'Insufficient balance' }, { symbol: 'BTC-USDT', units: 1 })
    expect(r.status).toBe('rejected')
    expect(r.reason).toBe('Insufficient balance')
    expect(r.orderId).toBeUndefined()
  })
})

describe('mapOkxPosition', () => {
  it('reads signed units straight from pos in net mode', () => {
    const p = mapOkxPosition({ instId: 'BTC-USDT-SWAP', posSide: 'net', pos: '-2', avgPx: '60000', upl: '12.5' })
    expect(p.units).toBe(-2)
    expect(p.side).toBe('short')
    expect(p.averagePrice).toBe(60_000)
    expect(p.unrealizedPL).toBe(12.5)
  })

  it('signs unsigned sizes by posSide in hedge mode', () => {
    expect(mapOkxPosition({ instId: 'X', posSide: 'short', pos: '3' }).units).toBe(-3)
    expect(mapOkxPosition({ instId: 'X', posSide: 'long', pos: '3' }).units).toBe(3)
  })

  it('maps a zero position to flat', () => {
    expect(mapOkxPosition({ instId: 'X', posSide: 'net', pos: '0' }).side).toBe('flat')
  })
})
