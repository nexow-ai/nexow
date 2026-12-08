// @vitest-environment node
//
// Facebook, Instagram, Home Assistant, CoinGecko, DefiLlama (services proxy)
// and Uniswap (on-chain v3 positions): read-only rules, feed mapping, the
// region-dependent CoinGecko header, DefiLlama's per-prefix hosts, and the
// Uniswap ABI decoding + liquidity math against a stubbed RPC.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { SERVICE_REST, resolveServiceRequest } from '~~/server/utils/serviceRest'
import { checkHomeAssistantPing, instagram, mapFacebookPost, mapInstagramMedia } from '~/connections/providers/socialHomeCrypto'
import {
  UNISWAP_CHAINS,
  decodeAbiString,
  encAddress,
  encUint,
  fetchUniswapPositions,
  positionAmounts,
  uniswapChains,
  uniswapHoldings
} from '~/connections/providers/uniswap'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const spec = (id: string) => SERVICE_REST[id]!

describe('Facebook and Instagram', () => {
  it('send the token as Bearer to the Graph host, GET only', () => {
    const r = resolveServiceRequest(spec('facebook'), { apiKey: 'EAA', path: '/123/posts', params: { limit: 5 } })
    expect(r).toMatchObject({ url: 'https://graph.facebook.com/123/posts?limit=5', method: 'GET' })
    expect(r.headers.Authorization).toBe('Bearer EAA')
    expect(resolveServiceRequest(spec('instagram'), { apiKey: 'IG', path: '/me/media' }).url).toBe('https://graph.instagram.com/me/media')
    // Publishing is a POST: refused.
    expect(() => resolveServiceRequest(spec('instagram'), { apiKey: 'IG', path: '/me/media_publish', params: { body: '{}' } })).toThrow(/takes no body/)
    expect(() => resolveServiceRequest(spec('facebook'), { apiKey: 'EAA', path: '/123/feed', params: { body: '{"message":"x"}' } })).toThrow(/takes no body/)
  })
  it('map posts to feed items', () => {
    const ig = mapInstagramMedia({ id: '1', caption: 'hi', media_type: 'VIDEO', thumbnail_url: 't.jpg', media_url: 'v.mp4', timestamp: '2026-12-01T10:00:00+0000', like_count: 5, comments_count: 2, username: 'acme', permalink: 'p' })
    expect(ig).toMatchObject({ provider: 'instagram', text: 'hi', createdAt: 1796119200, metrics: { likes: 5, replies: 2 }, media: ['t.jpg'], handle: 'acme' })
    const fb = mapFacebookPost({ id: '1_2', message: 'news', created_time: '2026-12-01T10:00:00+0000', shares: { count: 3 }, reactions: { summary: { total_count: 9 } }, comments: { summary: { total_count: 4 } } }, '1')
    expect(fb).toMatchObject({ provider: 'facebook', text: 'news', channel: '1', metrics: { likes: 9, replies: 4, reposts: 3 } })
  })
  it('Instagram feed refuses odd channels before any call', async () => {
    await expect(instagram.fetchFeed!({ channel: '../x' }, { apiKey: 'k', meta: {} } as never)).rejects.toThrow(/numeric/)
  })
})

describe('Home Assistant', () => {
  it('reads /api/ on the public URL, never a private host, never a POST', () => {
    const s = spec('home_assistant')
    expect(resolveServiceRequest(s, { apiKey: 't', baseUrl: 'https://abc.ui.nabu.casa', path: '/api/states' }).url).toBe('https://abc.ui.nabu.casa/api/states')
    expect(() => resolveServiceRequest(s, { apiKey: 't', baseUrl: 'https://192.168.1.10:8123', path: '/api/states' })).toThrow(/Private or local/)
    expect(() => resolveServiceRequest(s, { apiKey: 't', baseUrl: 'https://abc.ui.nabu.casa', path: '/api/services/light/turn_on', params: { body: '{}' } })).toThrow(/takes no body/)
  })
  it('recognises the API root answer', () => {
    expect(() => checkHomeAssistantPing({ message: 'API running.' })).not.toThrow()
    expect(() => checkHomeAssistantPing({})).toThrow(/Home Assistant/)
  })
})

describe('CoinGecko and DefiLlama', () => {
  it('CoinGecko picks the key header by plan and works keyless', () => {
    const s = spec('coingecko')
    expect(resolveServiceRequest(s, { path: '/api/v3/ping' }).headers).not.toHaveProperty('x-cg-demo-api-key')
    expect(resolveServiceRequest(s, { apiKey: 'CG-d', path: '/api/v3/ping' }).headers['x-cg-demo-api-key']).toBe('CG-d')
    const pro = resolveServiceRequest(s, { apiKey: 'CG-p', region: 'pro', path: '/api/v3/ping' })
    expect(pro.url).toBe('https://pro-api.coingecko.com/api/v3/ping')
    expect(pro.headers['x-cg-pro-api-key']).toBe('CG-p')
  })
  it('DefiLlama routes /coins, /stablecoins and /yields to their hosts', () => {
    const s = spec('defillama')
    expect(resolveServiceRequest(s, { path: '/v2/chains' }).url).toBe('https://api.llama.fi/v2/chains')
    expect(resolveServiceRequest(s, { path: '/coins/prices/current/coingecko:bitcoin' }).url).toBe('https://coins.llama.fi/prices/current/coingecko:bitcoin')
    expect(resolveServiceRequest(s, { path: '/yields/pools' }).url).toBe('https://yields.llama.fi/pools')
    expect(resolveServiceRequest(s, { path: '/stablecoins/stablecoins' }).url).toBe('https://stablecoins.llama.fi/stablecoins')
  })
})

describe('Uniswap', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('computes v3 amounts below, inside and above the range', () => {
    const L = 10n ** 18n
    const at = (tick: number) => BigInt(Math.round(Math.pow(1.0001, tick / 2) * 2 ** 96))
    const inside = positionAmounts(L, -100, 100, at(0))
    expect(inside.inRange).toBe(true)
    expect(inside.amount0).toBeCloseTo(inside.amount1, -12)
    expect(positionAmounts(L, 10, 100, at(0))).toMatchObject({ amount1: 0, inRange: false })
    expect(positionAmounts(L, -100, -10, at(0))).toMatchObject({ amount0: 0, inRange: false })
  })

  it('decodes ABI strings (dynamic and bytes32)', () => {
    const hex = (s: string) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join('')
    expect(decodeAbiString(`0x${encUint(32)}${encUint(4)}${hex('WETH').padEnd(64, '0')}`)).toBe('WETH')
    expect(decodeAbiString(`0x${hex('MKR').padEnd(64, '0')}`)).toBe('MKR')
  })

  it('enumerates positions, prices tokens and skips closed ones', async () => {
    const owner = '0x1111111111111111111111111111111111111111'
    const t0 = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const t1 = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
    const pool = '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640'
    const neg = (n: number) => BigInt.asUintN(256, BigInt(n)).toString(16).padStart(64, '0')
    const positions = (liquidity: bigint) =>
      `0x${encUint(0)}${encUint(0)}${encAddress(t0)}${encAddress(t1)}${encUint(500)}${neg(-200)}${neg(200)}${encUint(liquidity)}${encUint(0)}${encUint(0)}${encUint(0)}${encUint(0)}`
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts?: { body?: { params: [{ to: string; data: string }] } }) => {
        if (url.startsWith('https://coins.llama.fi')) {
          return { coins: { [`ethereum:${t0}`]: { symbol: 'USDC', decimals: 6, price: 1 }, [`ethereum:${t1}`]: { symbol: 'WETH', decimals: 18, price: 2000 } } }
        }
        const { data } = opts!.body!.params[0]
        if (data.startsWith('0x70a08231')) return { result: `0x${encUint(2)}` }
        if (data.startsWith('0x2f745c59')) return { result: `0x${encUint(data.endsWith(encUint(0)) ? 7 : 8)}` }
        if (data.startsWith('0x99fbab88')) return { result: positions(data.endsWith(encUint(7)) ? 10n ** 15n : 0n) }
        if (data.startsWith('0x1698ee82')) return { result: `0x${encAddress(pool)}` }
        if (data.startsWith('0x3850c7bd')) return { result: `0x${encUint(2n ** 96n)}${encUint(0)}` }
        throw new Error(`unexpected call ${data.slice(0, 10)}`)
      })
    )
    const list = await fetchUniswapPositions(UNISWAP_CHAINS.ethereum!, owner)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ tokenId: '7', pair: 'USDC/WETH', feeTier: 0.05, inRange: true, tickLower: -200, tickUpper: 200 })
    expect(list[0]!.usd).toBeGreaterThan(0)
    const holdings = uniswapHoldings(list)
    expect(holdings.map((h) => h.symbol).sort()).toEqual(['USDC', 'WETH'])
  })

  it('reads all five networks by default, or one', () => {
    expect(uniswapChains({}).map((c) => c.id)).toEqual(['ethereum', 'arbitrum', 'optimism', 'polygon', 'base'])
    expect(uniswapChains({ chain: 'base' }).map((c) => c.id)).toEqual(['base'])
    expect(() => uniswapChains({ chain: 'solana' })).toThrow(/unsupported/)
  })
})

describe('catalog wiring', () => {
  it('makes the six venues available', () => {
    for (const id of ['facebook', 'instagram', 'home_assistant', 'coingecko', 'defillama', 'uniswap']) {
      expect(PROVIDERS[id], id).toBeDefined()
      expect(getVenue(id)!.status, id).toBe('available')
      expect(getVenue(id)!.docs, id).toEqual(['social_home_crypto/SOCIAL_HOME_CRYPTO.md'])
    }
    expect(getVenue('instagram')!.capabilities).toContain('social_feed')
    expect(PROVIDERS.coingecko!.requiresKey).toBe(false)
    expect(getVenue('uniswap')!.auth!.fields.map((f) => f.key)).toEqual(['apiKey', 'chain'])
  })
})
