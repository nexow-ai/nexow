// @vitest-environment node
//
// The SOL price behind minting NXW with SOL: Pyth's Hermes first, Coinbase spot when
// Pyth doesn't answer (or answers something no one should sell at), null when neither
// does — cached a minute per isolate, ~3 s per source. Lamports are exact integer maths
// on a price already rounded UP to a whole lamport.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COINBASE_URL,
  HERMES_URL,
  __resetSolPriceForTests,
  nxwLamports,
  nxwPriceSol,
  parseCoinbase,
  parseHermes,
  priceSolFromUsd,
  solUsdPrice
} from '../../../server/utils/dao/solPrice'
import { SOL_USD_ID, coinbaseBody, hermesBody, stubNet } from './nxwFixture'

const NOW = Date.parse('2026-11-14T12:00:00Z')
const nowS = NOW / 1000

beforeEach(() => {
  __resetSolPriceForTests()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('parseHermes', () => {
  it('reads price × 10^expo for the SOL/USD feed', () => {
    expect(parseHermes(hermesBody('14523000000', -8, nowS), NOW)).toBeCloseTo(145.23, 10)
    expect(parseHermes({ parsed: [{ id: `0x${SOL_USD_ID}`, price: { price: '1452300', conf: '10', expo: -4, publish_time: nowS } }] }, NOW)).toBeCloseTo(145.23, 10)
  })

  it('refuses a stale, uncertain, absurd or foreign answer', () => {
    expect(parseHermes(hermesBody('14523000000', -8, nowS - 3600), NOW)).toBeNull()
    expect(parseHermes(hermesBody('14523000000', -8, nowS, '900000000'), NOW)).toBeNull() // ±$9 on $145
    expect(parseHermes(hermesBody('14523000000', -2, nowS), NOW)).toBeNull() // $145M a SOL
    expect(parseHermes(hermesBody('-1', -8, nowS), NOW)).toBeNull()
    expect(parseHermes({ parsed: [{ id: 'ff'.repeat(32), price: { price: '14523000000', conf: '1', expo: -8, publish_time: nowS } }] }, NOW)).toBeNull()
    expect(parseHermes({ parsed: 'nope' }, NOW)).toBeNull()
    expect(parseHermes(null, NOW)).toBeNull()
  })
})

describe('parseCoinbase', () => {
  it('reads the spot amount', () => {
    expect(parseCoinbase(coinbaseBody('145.23'))).toBe(145.23)
  })

  it('refuses the wrong pair or garbage', () => {
    expect(parseCoinbase({ data: { amount: '145.23', base: 'BTC', currency: 'USD' } })).toBeNull()
    expect(parseCoinbase({ data: { amount: 'lots' } })).toBeNull()
    expect(parseCoinbase({})).toBeNull()
    expect(parseCoinbase(null)).toBeNull()
  })
})

describe('solUsdPrice', () => {
  it('asks Pyth first, and only Pyth when it answers', async () => {
    const net = stubNet({ hermes: hermesBody('14523000000', -8), coinbase: coinbaseBody('999') })
    expect(await solUsdPrice()).toBeCloseTo(145.23, 10)
    expect(net.priceCalls).toEqual([HERMES_URL])
  })

  it('falls back to Coinbase when Pyth fails or answers nonsense', async () => {
    const net = stubNet({ hermes: null, coinbase: coinbaseBody('150') })
    expect(await solUsdPrice()).toBe(150)
    expect(net.priceCalls).toEqual([HERMES_URL, COINBASE_URL])

    __resetSolPriceForTests()
    net.hermes = { parsed: [] }
    expect(await solUsdPrice()).toBe(150)
  })

  it('is null when neither answers (and so is the NXW price in SOL)', async () => {
    stubNet({ hermes: null, coinbase: null })
    expect(await solUsdPrice()).toBeNull()
    __resetSolPriceForTests()
    expect(await nxwPriceSol()).toBeNull()
  })

  it('is null, not an error, when the network itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))
    expect(await solUsdPrice()).toBeNull()
  })

  it('gives up on a source after ~3 s', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url === COINBASE_URL) return Promise.resolve(Response.json(coinbaseBody('140')))
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    }))
    const price = solUsdPrice()
    await vi.advanceTimersByTimeAsync(3000)
    expect(await price).toBe(140)
  })

  it('answers from the cache for a minute, then asks again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const net = stubNet({ hermes: hermesBody('14523000000', -8, nowS) })
    await solUsdPrice()
    await solUsdPrice()
    expect(net.priceCalls).toHaveLength(1)
    vi.setSystemTime(NOW + 61_000)
    net.hermes = hermesBody('15000000000', -8, nowS + 61)
    expect(await solUsdPrice()).toBeCloseTo(150, 10)
    expect(net.priceCalls).toHaveLength(2)
  })

  it('shares one request between concurrent callers', async () => {
    const net = stubNet({ hermes: hermesBody('14523000000', -8) })
    await Promise.all([solUsdPrice(), solUsdPrice(), solUsdPrice()])
    expect(net.priceCalls).toHaveLength(1)
  })
})

describe('NXW in SOL', () => {
  it('prices one NXW in SOL rounded up to a whole lamport', () => {
    // 1 USDC ÷ $145.23 = 0.0068856297… SOL → 6 885 630 lamports.
    expect(priceSolFromUsd(145.23)).toBe(0.00688563)
    expect(priceSolFromUsd(100)).toBe(0.01)
  })

  it('turns a mint into ceil(amount × priceSol × 1e9) lamports, without float drift', () => {
    expect(nxwLamports(25, 0.00688563)).toBe(172_140_750n)
    expect(nxwLamports(10_000, priceSolFromUsd(145.23))).toBe(68_856_300_000n)
    expect(nxwLamports(1, 0.01)).toBe(10_000_000n)
    // A price finer than a lamport rounds the total UP.
    expect(nxwLamports(3, 0.0000000014)).toBe(5n)
  })

  it('serves the NXW price from the SOL/USD price', async () => {
    stubNet({ hermes: hermesBody('14523000000', -8) })
    expect(await nxwPriceSol()).toBe(0.00688563)
  })
})
